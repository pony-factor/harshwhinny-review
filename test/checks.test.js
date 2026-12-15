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
    execute:async(command,args,options)=>{
      executions++;assert.equal(command,process.execPath);
      assert.equal(args[0],path.join(canonicalRoot,"node_modules","@playwright","test","cli.js"));
      assert.equal(options.shell,false);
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
