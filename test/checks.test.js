"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {runApprovedChecks,normalizeCheckEvidence}=require("../src/checks");
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-checks-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  git("init");git("config","user.name","Test");git("config","user.email","test@example.org");
  await fs.writeFile(path.join(root,"a.js"),"1;\n");git("add",".");git("commit","-m","base");
  return {root,head:git("rev-parse","HEAD")};
}
test("fixed checks are opt-in and preserve actual exit status",async t=>{
  const {root,head}=await fixture(t);let executions=0;
  const canonicalRoot=await fs.realpath(root);
  const results=await runApprovedChecks({directory:root,baseRef:head,checks:["test","playwright"],
    approveCheck:async check=>check.name==="playwright",
    execute:async(options)=>{
      executions++;assert.equal(options.root,canonicalRoot);
      assert.equal(options.check,"playwright");assert.equal(options.head,head);
      throw Object.assign(Error("failed"),{code:1,stdout:"one failed",stderr:"assertion"});
    }});
  assert.equal(executions,1);assert.equal(results[0].status,"skipped");
  assert.equal(results[1].status,"failed");assert.match(results[1].output,/assertion/);
  await assert.rejects(runApprovedChecks({directory:root,baseRef:head,checks:["arbitrary command"]}),/supported/);
  assert.throws(()=>normalizeCheckEvidence(results,"other-head"),/checkout/);
  assert.throws(()=>normalizeCheckEvidence([{...results[1],status:"passed"}],head),/checkout/);
});
test("test-induced tracked modifications prevent a review",async t=>{
  const {root,head}=await fixture(t);
  await assert.rejects(runApprovedChecks({directory:root,baseRef:head,checks:["test"],
    approveCheck:async()=>true,execute:async()=>{await fs.writeFile(path.join(root,"a.js"),"changed");return {stdout:"ok"};}}),/uncommitted/);
});

test("sandbox uses only an immutable archive and restrictive container options",async t=>{
  const {root,head}=await fixture(t);
  const {runIsolatedCheck}=require("../src/sandbox");
  const calls=[];
  await runIsolatedCheck({root,head,check:"test",endpoint:"unix:///var/run/docker.sock",execute:async(command,args,opts)=>{
    calls.push({command,args,opts});
    if(command==="git"){
      assert.equal(args.at(-1),head);
      await fs.writeFile(args.find(x=>x.startsWith("--output=")).slice(9),"mock archive");
    }
    return {stdout:"ok"};
  }});
  const run=calls[1];
  assert.equal(run.command,"docker");
  for(const option of ["--network","none","--read-only","--cap-drop","ALL","no-new-privileges=true","--pull","never"])assert.ok(run.args.includes(option));
  assert.equal(run.args.filter(x=>x==="--mount").length,1);
  assert.ok(!run.args.some(x=>x.includes(root)));
  assert.equal(calls[2].args[2],"rm");
});
test("unavailable isolation never falls back to host execution",async t=>{
  const {root,head}=await fixture(t);
  const results=await runApprovedChecks({directory:root,baseRef:head,checks:["test"],approveCheck:async()=>true,
    execute:async()=>{throw Object.assign(Error("no daemon"),{code:"SANDBOX_UNAVAILABLE"});}});
  assert.equal(results[0].status,"unavailable");
});
