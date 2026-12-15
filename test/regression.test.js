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

test("targeted reproduction approves exact code and repeats both revisions",async t=>{
  const {root,base,head}=await fixture(t);
  const {openCheckout}=require("../src/checkout");
  const {reproduceFindings,normalizeFindingReproductions}=require("../src/finding-reproduction");
  const index=await openCheckout(root,base);
  const findings=[{path:"check.js",side:"RIGHT",line:1,body:"Exit status changed"}];
  const probe="module.exports=async ({assert})=>{assert.ok(true)};";
  const calls=[];
  const results=await reproduceFindings({index,findings,generate:async()=>({probe,description:"Test behavior"}),
    approve:async p=>{assert.equal(p.probe,probe);assert.equal(p.probeHash.length,64);return true;},
    execute:async input=>{
      assert.equal(input.probe,probe);assert.equal(input.check,"probe");calls.push(input.head);
      if(input.head===head)throw Object.assign(Error("assertion"),{code:42,stdout:"HARSHWHINNY_PROBE:ASSERTION\n"});
      return {stdout:"HARSHWHINNY_PROBE:PASS\n"};
    }});
  assert.deepEqual(calls,[base,base,head,head]);assert.equal(results[0].classification,"assertion-regression-reproduced");
  assert.equal(normalizeFindingReproductions(results,{head,ancestor:base,findings})[0].classification,"assertion-regression-reproduced");
  assert.throws(()=>normalizeFindingReproductions(results,{head:"wrong",ancestor:base,findings}),/match/);
  const denied=await reproduceFindings({index,findings,generate:async()=>({probe,description:"Test behavior"}),approve:async()=>false,execute:async()=>{throw Error("must not run");}});
  assert.equal(denied[0].status,"skipped");
  const failed=await reproduceFindings({index,findings,generate:async()=>({probe,description:"Test behavior"}),approve:async()=>true,
    execute:async()=>{throw Object.assign(Error("load failed"),{code:43,stdout:"HARSHWHINNY_PROBE:ERROR\n"});}});
  assert.equal(failed[0].classification,"inconclusive");
});
test("real container executes the same generated assertion on base and head",{skip:process.env.HARSHWHINNY_DOCKER_SMOKE!=="1"},async t=>{
  const {root}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  await fs.writeFile(path.join(root,"api.cjs"),"module.exports=()=>true;\n");git("add",".");git("commit","-m","api baseline");
  const base=git("rev-parse","HEAD");
  await fs.writeFile(path.join(root,"api.cjs"),"module.exports=()=>false;\n");git("add",".");git("commit","-m","api regression");
  const {openCheckout}=require("../src/checkout");
  const {reproduceFindings}=require("../src/finding-reproduction");
  const index=await openCheckout(root,base);
  const result=await reproduceFindings({index,findings:[{path:"api.cjs",side:"RIGHT",line:1,body:"Returns false"}],
    generate:async()=>({description:"API returns true",probe:"module.exports=async ({assert,load})=>assert.equal(load('./api.cjs')(),true);"}),
    approve:async()=>true});
  assert.equal(result[0].classification,"assertion-regression-reproduced",JSON.stringify(result));
  assert.equal(git("status","--porcelain"),"");
});
