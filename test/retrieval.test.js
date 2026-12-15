"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {hybridSearch,semanticChunks,partition}=require("../src/retrieval");
const {buildGraph,searchGraph}=require("../src/graph");
const file=(path,symbols=[],rest={})=>({path,symbols:symbols.map(name=>({name,line:1,kind:"function"})),calls:[],references:[],imports:[],...rest});
test("hybrid search prioritizes exact identifiers in natural language and fuses other results",async()=>{
  const graph={files:[file("definition.js",["validateAccount"],{semanticChunks:[{vector:[0,1],startLine:1,endLine:5}]}),
    file("reference.js",[],{calls:[{name:"validateAccount",line:9}],semanticChunks:[{vector:[1,0],startLine:8,endLine:10}]}),
    file("billing.js",["checkPayment"],{semanticChunks:[{vector:[1,0],startLine:100,endLine:105}]}),
    file("account-helpers.js",["accountHelper"]),file("substring.js",["validateAccountExtra"])],coverage:{}};
  const result=await hybridSearch(graph,"Where does validateAccount handle account?",{embed:async()=>[1,0]});
  assert.equal(result.ranked[0].path,"definition.js");
  assert.equal(result.ranked[1].path,"reference.js");
  assert.equal(result.exact.length,1);
  assert.equal(result.ranked.find(x=>x.path==="billing.js").bestChunk.startLine,100);
  assert.equal(result.semanticEnabled,true);
  assert.ok(result.ranked.find(x=>x.path==="account-helpers.js").reasons.includes("lexical"));
});
test("missing, incompatible, and denied embeddings fall back without losing exact results",async()=>{
  const graph={files:[file("a.js",["helloWorld"],{embeddingModel:"local",semanticChunks:[{vector:[1,0],startLine:1,endLine:2}]})]};
  for(const [embed,status] of [[async()=>{throw Error("denied")},"unavailable"],[async()=>[1,2,3],"incompatible-vectors"]]){
    const result=await hybridSearch(graph,"helloWorld",{embed,embeddingModel:"local"});
    assert.equal(result.semanticStatus,status);assert.equal(result.ranked[0].path,"a.js");
  }
  const result=await hybridSearch(graph,"helloWorld",{embed:async()=>{throw Error("must not call");},embeddingModel:"other"});
  assert.equal(result.semanticStatus,"no-indexed-vectors");
  assert.equal((await hybridSearch(graph,"HELLOWORLD")).exact.length,0);
});
test("bounded chunk embeddings include distant tail and retain no source text",async()=>{
  const source="const pony = '🦄';\n".repeat(3000)+"function tailMarker() {}\n";
  assert.equal(partition(source).map(x=>x.text).join(""),source);
  const seen=[];
  const indexed=await semanticChunks(source,async text=>{seen.push(text);return [1,2];});
  assert.equal(indexed.coverage.sampled,true);assert.equal(indexed.chunks.length,8);
  assert.match(seen.at(-1),/tailMarker/);
  assert.ok(indexed.chunks.every(x=>!Object.hasOwn(x,"text")));
});
test("incremental embedding cache reuses unchanged blobs and isolates model identity",async()=>{
  const source="function validate() { return true; }";
  const index={root:"/fixture",head:"a".repeat(40),manifest:[{name:"a.js",sha:"one",readable:true}],read:async()=>({text:source}),assertCurrent:async()=>{}};
  let calls=0;
  const embed=async()=>{calls++;return [1,0];};
  const first=await buildGraph(index,{embed,embeddingModel:"one"});
  assert.equal(calls,1);
  const second=await buildGraph(index,{embed,embeddingModel:"one",previousGraph:first});
  assert.equal(calls,1);assert.equal(second.coverage.embedded,0);
  const third=await buildGraph(index,{embed,embeddingModel:"two",previousGraph:second});
  assert.equal(calls,2);assert.equal(third.files[0].embeddingModel,"two");
  const fallback=await buildGraph(index,{embed:async()=>{throw Error("unavailable");},embeddingModel:"three",previousGraph:third});
  assert.equal(fallback.coverage.embeddingUnavailable,true);
  assert.equal((await searchGraph(fallback,"validate")).exact[0].path,"a.js");
});
