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

test("warm syntax trees incrementally reparse Unicode edits and agree with cold parses",()=>{
  const {createSyntaxIndexer}=require("../src/graph");
  const syntax=createSyntaxIndexer(),root="/fixture";
  const before="const emoji = '🐴';\nfunction run() { oldCall(); }\n";
  const after="const emoji = '🦄';\nfunction run() {\n  newCall();\n}\n";
  assert.equal(syntax.parse(root,"a.js",before).incremental,false);
  const second=syntax.parse(root,"a.js",after);
  assert.equal(second.incremental,true);
  assert.deepEqual(second.data,parseSource("a.js",after));
  syntax.retain(root,[]);
  assert.equal(syntax.parse(root,"a.js",after).incremental,false);
  syntax.clear();
});
test("real checkout changes reparse only new blobs and refresh dependent edges",async t=>{
  const {execFileSync}=require("node:child_process");
  const {openCheckout}=require("../src/checkout");
  const {createSyntaxIndexer}=require("../src/graph");
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-incremental-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,"checkout"),storageDirectory=path.join(dir,"cache");
  await fs.mkdir(root);
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  const write=(name,value)=>fs.writeFile(path.join(root,name),value);
  git("init");git("config","user.name","Test");git("config","user.email","test@example.org");
  await write("target.js","export function validate() { return true; }\n");
  await write("caller.js","import {validate} from './target.js'; validate();\n");
  await write("unchanged.py","def helper():\n    return True\n");
  git("add",".");git("commit","-m","base");const base=git("rev-parse","HEAD");
  const syntaxIndexer=createSyntaxIndexer(),options={storageDirectory,syntaxIndexer};
  const first=await buildGraph(await openCheckout(root,base),options);
  assert.equal(first.coverage.parsed,3);
  assert.ok(impact(first,["target.js"]).affected.some(x=>x.path==="caller.js"));
  const second=await buildGraph(await openCheckout(root,base),options);
  assert.equal(second.coverage.parsed,0);assert.equal(second.coverage.reused,3);
  await write("target.js","export function validateNew() { return false; }\n");
  git("mv","unchanged.py","renamed.py");git("add",".");git("commit","-m","change and rename");
  const third=await buildGraph(await openCheckout(root,base),options);
  assert.equal(third.coverage.parsed,1);assert.equal(third.coverage.incremental,1);
  assert.equal(third.coverage.reused,2);assert.equal(third.coverage.reusedByBlob,1);
  assert.equal(third.coverage.changed,1);assert.equal(third.coverage.added,1);assert.equal(third.coverage.removed,1);
  assert.equal(lookup(third,"validate").length,0);assert.equal(lookup(third,"validateNew")[0].path,"target.js");
  assert.equal(lookup(third,"helper")[0].path,"renamed.py");
  assert.ok(!third.edges.some(x=>x.symbol==="validate"&&x.kind==="candidate call"));
  git("rm","target.js");git("commit","-m","delete");
  const fourth=await buildGraph(await openCheckout(root,base),options);
  assert.equal(fourth.coverage.removed,1);assert.equal(fourth.coverage.parsed,0);
  assert.ok(!fourth.edges.some(x=>x.to==="target.js"));
});
test("ephemeral index needs no storage and accepts a previous in-memory graph",async()=>{
  const index={root:"/fixture",head:"a".repeat(40),manifest:[{name:"a.js",sha:"one",readable:true}],read:async()=>({text:"function a(){}"}),assertCurrent:async()=>{}};
  const first=await buildGraph(index);
  assert.equal(first.coverage.parsed,1);
  const next=await buildGraph({...index,read:async()=>{throw Error("unchanged blob must not be read");}},{previousGraph:first});
  assert.equal(next.coverage.reused,1);
});

test("Tree-sitter accepts source larger than the binding default buffer",()=>{
  const source="// filler\n".repeat(10000)+"function distantSymbol() { return true; }\n";
  assert.ok(parseSource("long.js",source).symbols.some(x=>x.name==="distantSymbol"));
});
