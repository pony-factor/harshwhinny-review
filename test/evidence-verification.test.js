"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {verifyFindings,checkQuotes}=require("../src/verification");
const finding={path:"a.js",side:"RIGHT",line:2,body:"The caller cannot handle null"};
const index={head:"a",base:"b",ancestor:"c",
  patch:async()=>({patch:"-return 1;\n+return null;",lines:new Set(["RIGHT:2","LEFT:2"])}),
  read:async(path,version)=>path==="a.js"?{text:version==="head"?"function value(){\n  return null;\n}":"function value(){\n  return 1;\n}"}:
    path==="caller.js"?{text:"const result = value().toString();"}:{omitted:"Protected or missing"}};
const quote={path:"a.js",version:"head",line:2,text:"  return null;"};
test("checks exact line and version; rejects fabricated, shifted, protected and whitespace-altered evidence",async()=>{
  assert.deepEqual(await checkQuotes(index,[quote]),[quote]);
  for(const bad of [{text:"return null;"},{line:3},{version:"base"},{path:"secret.key"},{text:"  return false;"}])
    assert.equal(await checkQuotes(index,[{...quote,...bad}]),null);
  await assert.rejects(checkQuotes(index,[]),/Invalid/);
  await assert.rejects(checkQuotes(index,[{...quote,line:0}]),/Invalid/);
});
test("independent verifier can request caller context and replay it with the original patch",async()=>{
  const calls=[];
  const result=await verifyFindings({index,findings:[finding],retrieveContext:async request=>{
    assert.deepEqual(request,{path:"caller.js",startLine:1,endLine:1});
    return {name:"caller.js",text:(await index.read("caller.js","head")).text};
  },runVerifier:async input=>{
    calls.push(input);
    if(input.round===0)return {requests:[{path:"caller.js",startLine:1,endLine:1}]};
    assert.match(input.prompt,/return null/);
    assert.match(input.prompt,/value\(\)\.toString/);
    return {confirmed:true,reason:"Caller dereferences null",quotes:[quote,{path:"caller.js",version:"head",line:1,text:"const result = value().toString();"}]};
  }});
  assert.equal(calls.length,2);
  assert.equal(calls[0].sessionId,calls[1].sessionId);
  assert.deepEqual(result.verified,[finding]);
  assert.equal(result.confirmations[0].quotes.length,2);
});
test("fabricated quotes reject the finding; missing quotes fail closed",async()=>{
  const result=await verifyFindings({index,findings:[finding],runVerifier:async()=>({confirmed:true,reason:"Claim",quotes:[{...quote,text:"invented"}]})});
  assert.deepEqual(result.verified,[]);
  assert.match(result.rejected[0].reason,/did not match/);
  await assert.rejects(verifyFindings({index,findings:[finding],runVerifier:async()=>({confirmed:true,reason:"Claim"})}),/Invalid independent verification quotes/);
});
test("bounds verifier requests and honors cancellation",async()=>{
  let rounds=0;
  await assert.rejects(verifyFindings({index,findings:[finding],retrieveContext:async()=>({text:"example"}),runVerifier:async()=>{rounds++;return {requests:[{query:"value"}]};}}),/exhausted/);
  assert.equal(rounds,4);
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(verifyFindings({index,findings:[finding],signal:controller.signal,runVerifier:async()=>{throw Error("unexpected");}}),/aborted/i);
});
