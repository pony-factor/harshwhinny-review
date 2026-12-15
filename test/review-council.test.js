"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createCouncil,councilSummary}=require("../src/review-council");
const primary=async()=>{};
const finding={path:"a.js",side:"RIGHT",line:1,body:"Defect"};
const options=runCouncil=>({runSession:primary,runCouncil});
function args(overrides={}){
  return {name:"a.js",data:{head:"a",fileContext:{digests:["PRIMARY DIGEST"]},earlierReview:[{notes:"PRIMARY FINDING"}],patch:"source"},
    change:{name:"a.js"},parse:x=>x,json:JSON.stringify,findingsFor:x=>x.findings,
    instructions:"review source",inspectFile:async inspect=>({digests:[(await inspect({text:"exact source"})).understanding]}),
    retrieve:async()=>({text:"caller source"}),...overrides};
}
test("separate council session independently inspects chunks and requests context",async()=>{
  const turns=[];
  const council=createCouncil(options(async input=>{
    turns.push(input);
    assert.doesNotMatch(input.prompt,/PRIMARY DIGEST|PRIMARY FINDING/);
    if(input.kind==="understand")return {understanding:"Independent digest"};
    if(input.round===1){assert.match(input.prompt,/Independent digest/);return {requests:[{path:"caller.js"}]};}
    assert.match(input.prompt,/caller source/);
    return {findings:[finding],notes:"done"};
  }));
  await council.reviewFile(args());
  const result=council.judge([finding]);
  assert.equal(result.ledger[0].agreement,"separate-session agreement");
  assert.equal(result.completed,1);
  assert.deepEqual(turns.map(t=>t.round),[0,1,2]);
  assert.equal(new Set(turns.map(t=>t.sessionId)).size,1);
});
test("conservative judge retains single-seat findings and conflicting fixes",async()=>{
  const other={...finding,line:2,body:"Other defect"};
  const council=createCouncil({...options(async()=>({findings:[{...finding,suggestion:"fix B"},other],notes:"done"})),primaryFamily:"gpt",councilFamily:"ollama"});
  await council.reviewFile(args({inspectFile:async()=>({mode:"full"})}));
  const result=council.judge([{...finding,suggestion:"fix A"}]);
  assert.equal(result.findings.length,2);
  assert.equal(result.findings[0].suggestion,undefined);
  assert.equal(result.ledger[0].agreement,"cross-family agreement");
  assert.deepEqual(result.ledger[0].alternatives,["fix A","fix B"]);
  assert.equal(result.ledger[1].agreement,"single reviewer");
  const report=councilSummary(result,[result.findings[1]]);
  assert.equal(report.counts.removedByVerification,1);
  assert.equal(report.ledger[0].retained,false);
});
test("does not infer cross-family agreement for unspecified or equal model families",async()=>{
  for(const [a,b] of [[undefined,undefined],["gpt","gpt"]]){
    const c=createCouncil({...options(async()=>({findings:[finding],notes:"done"})),primaryFamily:a,councilFamily:b});
    await c.reviewFile(args({inspectFile:async()=>({mode:"full"})}));
    assert.equal(c.judge([finding]).crossFamily,false);
  }
  assert.throws(()=>createCouncil(options(primary)),/separate/);
  assert.equal(createCouncil({runSession:primary}),undefined);
});
test("malformed or exhausted council review is explicitly incomplete",async()=>{
  const c=createCouncil(options(async()=>({requests:[{query:"x"}]})));
  await c.reviewFile(args({inspectFile:async()=>({mode:"full"})}));
  const result=c.judge([finding]);
  assert.equal(result.omitted.length,1);
  assert.deepEqual(result.findings,[finding]);
});
test("council cancellation propagates",async()=>{
  const controller=new AbortController();
  controller.abort();
  const c=createCouncil({...options(async()=>{throw Error("unexpected");}),signal:controller.signal});
  await assert.rejects(c.reviewFile(args()),/aborted/i);
});
