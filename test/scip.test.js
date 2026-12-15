"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {loadScip,span}=require("../src/scip");
const core="scip-java maven example 1 api/Service#run().",other="scip-java maven example 1 api/Other#run().",impl="scip-java maven example 1 api/Impl#run().";
const files=["src/Service.java","src/Caller.java","src/Other.java","src/Impl.java","tests/ServiceTest.java"];
const index={head:"a".repeat(40),ancestor:"b".repeat(40),names:[files[0]],manifest:[...files.map(name=>({name,readable:true})),{name:"secret.key",readable:false}],baseManifest:files.map(name=>({name,readable:true}))};
const occ=(symbol,range,symbolRoles=0,extra={})=>({symbol,range,symbolRoles,...extra});
const doc=(relativePath,occurrences,symbols=[])=>({relativePath,occurrences,symbols});
const head={revision:index.head,index:{documents:[
  doc(files[0],[occ(core,[1,0,3],1,{enclosingRange:[1,0,5,0]}),occ("local 1",[2,0,1],1)]),
  doc(files[1],[occ(core,[4,0,3]),occ(other,[5,0,3]),occ("local 1",[6,0,1])]),
  doc(files[2],[occ(other,[0,0,3],1)]),
  doc(files[3],[occ(impl,[2,0,3],1)],[{symbol:impl,relationships:[{symbol:core,isImplementation:true}]}]),
  doc(files[4],[occ(core,[3,0,3],32)]),
  doc("secret.key",[occ(core,[0,0,3])]),doc("../outside",[occ(core,[0,0,3])])
]}};
test("matches symbol identity, prioritizes changed enclosing definitions, and includes implementations",()=>{
  const result=loadScip(index,{head});
  const hit=result.forFile(files[0],new Set(["RIGHT:4"])).head;
  assert.equal(hit.changedDefinitions,1);
  assert.deepEqual(hit.affected.map(x=>[x.path,x.kind,x.line]),[[files[3],"implementation",3],[files[1],"reference",5],[files[4],"reference",4]]);
  assert.ok(hit.affected.at(-1).test);
  assert.equal(result.summary.head.coverage.rejectedDocuments,2);
  assert.doesNotMatch(JSON.stringify(hit),/secret.key|outside|local 1/);
  assert.equal(result.forFile(files[0],new Set(["RIGHT:6"])).head.changedDefinitions,0);
});
test("reads legacy and typed zero-based half-open ranges",()=>{
  assert.deepEqual(span({range:[2,1,4]}),{start:3,end:3});
  assert.deepEqual(span({range:[2,1,4,0]}),{start:3,end:4});
  assert.deepEqual(span({range:[99,0,1],single_line_range:{line:0,end_character:3}}),{start:1,end:1});
  assert.deepEqual(span({multiLineRange:{startLine:1,startCharacter:2,endLine:3,endCharacter:1}}),{start:2,end:4});
  assert.equal(span({range:[2,4,1]}),null);
});
test("merge-base indexes remain separate and stale revisions are rejected",()=>{
  const base={revision:index.ancestor,index:{documents:[{relative_path:files[0],occurrences:[{symbol:core,range:[0,0,3],symbol_roles:1}]},doc(files[1],[occ(core,[1,0,3])])]}};
  const result=loadScip(index,{head:{...head,revision:index.ancestor},base});
  assert.equal(result.summary.head.status,"unavailable");
  const hit=result.forFile(files[0],new Set(["LEFT:1"])).base;
  assert.equal(hit.changedDefinitions,1);
  assert.equal(hit.affected[0].line,2);
  assert.equal(loadScip(index,undefined),undefined);
});
test("ignores duplicate documents and bounds evidence volume",()=>{
  const docs=[...head.index.documents,doc(files[1],[occ(core,[9,0,3])])];
  const r=loadScip(index,{head:{revision:index.head,index:{documents:docs}}});
  assert.ok(!r.forFile(files[0],new Set()).head.affected.some(x=>x.path===files[1]));
  const paths=Array.from({length:60},(_,i)=>"src/Use"+i+".java");
  const bigger={...index,manifest:[...index.manifest,...paths.map(name=>({name,readable:true}))]};
  const big=loadScip(bigger,{head:{revision:index.head,index:{documents:[head.index.documents[0],...paths.map(p=>doc(p,[occ(core,[0,0,3])]))]}}});
  const hit=big.forFile(files[0],new Set(["RIGHT:4"])).head;
  assert.equal(hit.affected.length,12);
  assert.equal(hit.truncated,true);
});
