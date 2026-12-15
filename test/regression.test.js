"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {reproduceRegressions}=require("../src/regression");
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-repro-"));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  git("init");git("config","user.name","Test");git("config","user.email","test@example.org");
  await fs.writeFile(path.join(root,"package.json"),JSON.stringify({scripts:{test:"node check.js"}}));
  await fs.writeFile(path.join(root,"check.js"),"process.exit(0);\n");git("add",".");git("commit","-m","base");
  const base=git("rev-parse","HEAD");
  await fs.writeFile(path.join(root,"check.js"),"process.exit(1);\n");git("add",".");git("commit","-m","break");
  return {root,base,head:git("rev-parse","HEAD")};
}
test("reproduction compares exact revisions and distinguishes baseline failure",async t=>{
  const {root,base,head}=await fixture(t),calls=[];
  const results=await reproduceRegressions({directory:root,baseRef:base,checks:["test"],approve:async()=>true,
    execute:async input=>{calls.push(input.head);if(input.head===head)throw Object.assign(Error("failed"),{code:1,stdout:"assertion"});return {stdout:"passed"};}});
  assert.deepEqual(calls,[base,head]);assert.equal(results[0].classification,"regression-reproduced");
  const skipped=await reproduceRegressions({directory:root,baseRef:base,checks:["test"],approve:async()=>false,execute:async()=>{throw Error("must not run");}});
  assert.equal(skipped[0].classification,"inconclusive");
});
test("real offline container reproduces a regression",{skip:process.env.HARSHWHINNY_DOCKER_SMOKE!=="1"},async t=>{
  const {root,base}=await fixture(t);
  const results=await reproduceRegressions({directory:root,baseRef:base,checks:["test"],approve:async()=>true});
  assert.equal(results[0].classification,"regression-reproduced",JSON.stringify(results));
});
