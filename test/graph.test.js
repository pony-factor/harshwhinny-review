"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {buildGraph,parseSource,lookup,searchGraph,impact}=require("../src/graph");
test("Tree-sitter extracts definitions, calls, interfaces and Python symbols",()=>{
  assert.ok(parseSource("x.js","function run() { validate(); }").calls.some(x=>x.name==="validate"));
  assert.ok(parseSource("x.ts","interface Account { id: string }").symbols.some(x=>x.name==="Account"));
  assert.ok(parseSource("x.py","def validate():\n    return True\n").symbols.some(x=>x.name==="validate"));
});
test("persistent graph reuses blobs, removes deleted nodes, ranks semantic results and traces impact",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-graph-"));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const source={"validate.js":"export function validate() { return true; }","caller.js":"import { validate } from './validate.js'; validate();"};
  const index={root:path.join(dir,"checkout"),head:"a".repeat(40),manifest:Object.keys(source).map((name,i)=>({name,sha:String(i),readable:true})),read:async name=>({text:source[name]}),assertCurrent:async()=>{}};
  const options={storageDirectory:path.join(dir,"cache"),embeddingModel:"fixture",embed:async s=>s.includes("validate")?[1,0]:[0,1]};
  const first=await buildGraph(index,options);
  assert.equal(first.coverage.parsed,2);assert.equal(lookup(first,"validate")[0].path,"validate.js");
  assert.equal(impact(first,["validate.js"]).affected[0].path,"caller.js");
  assert.equal((await searchGraph(first,"validate",{embed:options.embed})).semanticEnabled,true);
  const second=await buildGraph(index,options);assert.equal(second.coverage.reused,2);assert.equal(second.coverage.embedded,0);
  index.manifest.pop();const third=await buildGraph(index,options);assert.equal(third.files.length,1);assert.equal(third.edges.length,0);
});
