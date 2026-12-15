"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {openCheckout,reviewCheckout}=require("../src");
const {buildGraph}=require("../src/graph");
const {analyzePullRequest,symbolChanges}=require("../src/pr-impact");
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-impact-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  async function write(name,value){const dest=path.join(root,name);await fs.mkdir(path.dirname(dest),{recursive:true});await fs.writeFile(dest,value);}
  git("init");git("config","user.name","Test");git("config","user.email","test@example.org");
  await write("api.js","export function validate() { return true; }\nexport function stable() { return 1; }\n");
  await write("old.js","export function legacy() { return 1; }\n");
  await write("caller.js","import {validate} from './api.js';\nexport function callApi() { return validate(); }\n");
  await write("test/caller.test.js","import {callApi} from '../caller.js';\ncallApi();\n");
  await write("legacy-user.js","import {legacy} from './old.js';\nlegacy();\n");
  await write("unrelated.js","function elsewhere() { return 1; }\n");
  git("add",".");git("commit","-m","base");const base=git("rev-parse","HEAD");
  await write("api.js","\nexport function validate() { return false; }\nexport function stable() { return 1; }\n");
  await write("caller.js","import {validate} from './api.js';\nexport function callApi() { return !validate(); }\n");
  git("rm","old.js");git("add",".");git("commit","-m","change");
  return {root,base};
}
test("PR impact compares actual revisions, tracks removed APIs, tests and changed-file interactions",async t=>{
  const {root,base}=await fixture(t),index=await openCheckout(root,base),graph=await buildGraph(index);
  const result=await analyzePullRequest(index,graph);
  const api=result.byFile.get("api.js"),old=result.byFile.get("old.js");
  assert.deepEqual(api.changedSymbols.map(x=>[x.name,x.change]),[["validate","modified"]]);
  assert.ok(api.changedFileInteractions.some(x=>x.path==="caller.js"));
  assert.ok(api.affectedTests.some(x=>x.path==="test/caller.test.js"&&x.chain.includes("caller.js")));
  assert.ok(!api.affected.some(x=>x.path==="unrelated.js"));
  assert.equal(old.change,"deleted");
  assert.ok(old.changedSymbols.some(x=>x.name==="legacy"&&x.change==="removed"));
  assert.ok(old.affected.some(x=>x.path==="legacy-user.js"&&x.versions.includes("base")&&!x.versions.includes("head")));
  assert.ok(old.removedEdges.some(x=>x.from==="legacy-user.js"));
  assert.equal(result.summary.ancestor,base);
  assert.ok(result.summary.coverage.base.reused>=3);
});
test("impact is part of existing per-file and overall GPT review, without an extra agent",async t=>{
  const {root,base}=await fixture(t),calls=[];
  const report=await reviewCheckout({directory:root,baseRef:base,runSession:async input=>{
    calls.push(input);
    const data=JSON.parse(input.prompt.slice(input.prompt.indexOf("\n")+1));
    if(input.kind==="summary"){
      assert.ok(data.prImpact.affectedTests.includes("test/caller.test.js"));return {summary:"Reviewed impact"};
    }
    assert.equal(data.graphImpact.path,data.name);
    if(data.name==="old.js")assert.ok(data.graphImpact.affected.some(x=>x.path==="legacy-user.js"));
    return {findings:[],notes:"Reviewed"};
  }});
  assert.equal(report.complete,true,JSON.stringify(report.omitted));
  assert.equal(calls.length,4);assert.equal(new Set(calls.map(x=>x.sessionId)).size,1);
  assert.ok(report.impact.affectedTests.includes("test/caller.test.js"));
});
test("line movement and duplicated names do not invent changes to unchanged definitions",()=>{
  const s={name:"same",kind:"function",fingerprint:"a",line:1,startLine:1,endLine:2};
  assert.deepEqual(symbolChanges([s],[{...s,line:9,startLine:9,endLine:10}]),[]);
  const changed=symbolChanges([s,{...s,fingerprint:"b"}],[s,{...s,fingerprint:"c"}]);
  assert.equal(changed[0].change,"modified");assert.equal(changed[0].ambiguous,true);
});
