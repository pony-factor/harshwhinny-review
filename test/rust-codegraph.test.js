"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {loadRustCodegraph}=require("../src/rust-codegraph");
const root="/tmp/snapshot",p="src/core.rs";
const files=[p,"src/caller.rs","src/likely.rs","src/guess.rs","tests/core.rs"].map(name=>({name,readable:true}));
const fixture=()=>({head:"a".repeat(40),ancestor:"b".repeat(40),names:[p],manifest:[...files,{name:"secret.key",readable:false}],baseManifest:files,
  read:async name=>{assert.notEqual(name,"secret.key");return {text:"line\nline\nline\nline\nline"};}});
const ref=(file,confidence,kind="call",line=2,extra={})=>({file:root+"/"+file,confidence,kind,line,text:"untrusted snippet",...extra});
const response=(refs,extra={})=>({ok:true,data:{targets:[{file:root+"/"+p,line:1,end_line:4,qname:"untrusted symbol"}],refs,total:refs.length,...extra}});
const entry=(index,responses)=>({revision:index.head,sourceRoot:root,responses});
test("preserves reference kind and resolution tier and ranks exact edges before guesses",async()=>{
  const index=fixture();
  const graph=await loadRustCodegraph(index,{head:entry(index,[response([ref("src/guess.rs","name_only"),ref("src/likely.rs","likely"),ref("src/caller.rs","exact"),ref("tests/core.rs","exact","ref")])])});
  const hit=graph.forFile(p,new Set(["RIGHT:3"])).head;
  assert.deepEqual(hit.affected.map(x=>[x.path,x.confidence,x.kind]),[["tests/core.rs","exact","ref"],["src/caller.rs","exact","call"],["src/likely.rs","likely","call"],["src/guess.rs","name_only","call"]]);
  assert.ok(hit.affected.every(x=>x.definitionChanged));
  assert.doesNotMatch(JSON.stringify(hit),/untrusted|\/tmp\//);
  assert.equal(graph.forFile(p,new Set(["RIGHT:5"])).head.affected[0].definitionChanged,false);
});
test("rejects ambiguous targets, stale snippets, inaccessible paths and invalid source locations",async()=>{
  const index=fixture();
  const refs=[ref("secret.key","exact"),ref("../outside","exact"),ref("src/caller.rs","exact","call",99),ref("src/caller.rs","exact","call",2,{note:"stale"}),ref("src/caller.rs","unknown"),ref("src/caller.rs","exact","call",2,{file:"/tmp/snapshot-other/src/caller.rs"}),ref("src/caller.rs","exact")];
  const ambiguous=response([],{targets:[{file:root+"/"+p,line:1,end_line:4},{file:root+"/"+p,line:2,end_line:3}]});
  const graph=await loadRustCodegraph(index,{head:entry(index,[ambiguous,response(refs)])});
  assert.equal(graph.summary.head.coverage.rejectedResponses,1);
  assert.equal(graph.summary.head.coverage.rejectedSites,6);
  assert.equal(graph.forFile(p,new Set()).head.affected.length,1);
});
test("checks revisions separately and ignores omitted input",async()=>{
  const index=fixture(),head=entry(index,[response([ref("src/caller.rs","exact")])]);
  const graph=await loadRustCodegraph(index,{head:{...head,revision:index.ancestor},base:{...head,revision:index.ancestor}});
  assert.equal(graph.summary.head.status,"unavailable");
  assert.equal(graph.forFile(p,new Set(["LEFT:1"])).base.affected[0].definitionChanged,true);
  assert.equal(await loadRustCodegraph(index,undefined),undefined);
});
test("bounds results, reports upstream truncation and deduplicates sites",async()=>{
  const index=fixture(),paths=Array.from({length:25},(_,i)=>"src/use"+i+".rs");
  index.manifest.push(...paths.map(name=>({name,readable:true})));
  const refs=paths.flatMap(file=>[ref(file,"exact"),ref(file,"likely")]);
  const graph=await loadRustCodegraph(index,{head:entry(index,[response(refs,{total:100})])});
  const hit=graph.forFile(p,new Set()).head;
  assert.equal(hit.affected.length,12);
  assert.ok(hit.affected.every(x=>x.confidence==="exact"));
  assert.equal(hit.truncated,true);
});
