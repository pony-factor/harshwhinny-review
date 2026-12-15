"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {loadCodeReviewGraph}=require("../src/code-review-graph");
const file=name=>({name,readable:true});
const index={head:"a".repeat(40),ancestor:"b".repeat(40),manifest:[file("src/core.go"),file("src/caller.go"),file("src/handler.go"),file("tests/core_test.go"),{name:"secret.key",readable:false}],baseManifest:[file("src/old.go"),file("src/caller.go")]};
const node=(qualified_name,file_path)=>({qualified_name,file_path,name:"Do not pass arbitrary source metadata"});
const edge=(source,target,kind)=>({source,target,kind});
const head={revision:index.head,sourceRoot:"/tmp/snapshot",graph:{
  nodes:[node("core","/tmp/snapshot/src/core.go"),node("caller","src/caller.go"),node("handler","src/handler.go"),node("test","tests/core_test.go"),node("secret","secret.key"),node("outside","/tmp/other/src/caller.go"),node("missing","missing.go")],
  edges:[edge("caller","core","CALLS"),edge("handler","caller","IMPORTS_FROM"),edge("core","test","TESTED_BY"),edge("secret","core","CALLS"),edge("outside","core","CALLS"),edge("missing","core","CALLS"),edge("core","handler","CONTAINS"),edge("core","caller","CALLS")]}};
test("imports upstream JSON shape and follows dependency and test direction across languages",()=>{
  const imported=loadCodeReviewGraph(index,{head});
  const result=imported.forFile("src/core.go");
  assert.equal(result.head.status,"available");
  assert.deepEqual(result.head.affected.map(x=>x.path),["tests/core_test.go","src/caller.go","src/handler.go"]);
  assert.deepEqual(result.head.affected[2].chain,["src/handler.go","src/caller.go","src/core.go"]);
  assert.equal(result.base.status,"not supplied");
  assert.equal(imported.summary.head.coverage.rejectedNodes,3);
  assert.doesNotMatch(JSON.stringify(result),/secret\.key|\/tmp\/|arbitrary source metadata/);
  assert.equal(imported.forFile("missing.go").head.status,"not indexed");
});
test("independently binds base export to merge base and refuses stale revision",()=>{
  const base={revision:index.ancestor,graph:{nodes:[node("old","src/old.go"),node("caller","src/caller.go")],edges:[edge("caller","old","CALLS")]}};
  const imported=loadCodeReviewGraph(index,{head:{...head,revision:index.ancestor},base});
  assert.equal(imported.summary.head.status,"unavailable");
  assert.equal(imported.forFile("src/old.go").base.affected[0].path,"src/caller.go");
  assert.equal(imported.forFile("src/core.go").base.status,"not indexed");
  assert.equal(loadCodeReviewGraph(index,undefined),undefined);
});
test("ambiguous identifiers, unknown endpoints and traversal cannot inject context",()=>{
  const graph={nodes:[node("core","src/core.go"),node("same","src/caller.go"),node("same","src/handler.go"),node("traversal","src/../src/caller.go")],edges:[edge("same","core","CALLS"),edge("traversal","core","CALLS"),edge("unknown","core","CALLS")]};
  const imported=loadCodeReviewGraph(index,{head:{revision:index.head,graph}});
  assert.deepEqual(imported.forFile("src/core.go").head.affected,[]);
});
test("bounds blast radius, deduplicates and exposes partial coverage",()=>{
  const paths=Array.from({length:25},(_,n)=>"src/caller"+n+".go");
  const large={...index,manifest:[file("src/core.go"),...paths.map(file)]};
  const graph={nodes:[node("core","src/core.go"),...paths.map(p=>node(p,p))],edges:paths.flatMap(p=>[edge(p,"core","CALLS"),edge(p,"core","CALLS")]),neighbourhood:{}};
  const imported=loadCodeReviewGraph(large,{head:{revision:index.head,graph}});
  assert.equal(imported.forFile("src/core.go").head.affected.length,16);
  assert.equal(imported.forFile("src/core.go").head.truncated,true);
  assert.equal(imported.summary.head.coverage.acceptedEdges,25);
  assert.equal(imported.summary.head.coverage.seeded,true);
});
