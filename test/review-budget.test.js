"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {withReviewBudget,normalizeBudget,ReviewBudgetError}=require("../src/review-budget");
const input=(kind="review",prompt="é")=>({kind,prompt,sessionId:"session",round:0});
test("counts logical turns across reviewer and verifier without exposing content",async()=>{
  const runSession=async()=>({secret:"private response"});
  const runVerifier=async()=>"{\"confirmed\":true}";
  const r=await withReviewBudget({runSession,runVerifier},async options=>{
    await options.runSession(input("review"));
    await options.runVerifier(input("verify","private prompt"));
    return {complete:true};
  });
  assert.equal(r.complete,true);
  const usage=r.reviewUsage;
  assert.equal(usage.attempted,2);
  assert.equal(usage.returned,2);
  assert.equal(usage.failed,0);
  assert.equal(usage.byKind.review.promptBytes,2);
  assert.equal(usage.byKind.verify.responseBytes,Buffer.byteLength("{\"confirmed\":true}"));
  assert.equal(usage.providerTokens,null);
  assert.equal(usage.billedCost,null);
  assert.doesNotMatch(JSON.stringify(usage),/private prompt|private response|secret/);
});
test("counts failed adapter calls without falsely counting a response",async()=>{
  const result=await withReviewBudget({runSession:async()=>{throw Error("model unavailable");}},async o=>{
    await assert.rejects(o.runSession(input()),/unavailable/);
    return {complete:false};
  });
  assert.equal(result.reviewUsage.attempted,1);
  assert.equal(result.reviewUsage.failed,1);
  assert.equal(result.reviewUsage.returned,0);
  assert.equal(result.reviewUsage.responseBytes,0);
});
test("enforces aggregate turn cap across seats and fails closed even if caller catches it",async()=>{
  let dispatched=0;
  const primary=async()=>{dispatched++;return {};};
  const secondary=async()=>{dispatched++;return {};};
  await assert.rejects(withReviewBudget({runSession:primary,runVerifier:secondary,reviewBudget:{maxTurns:1}},async o=>{
    await o.runSession(input());
    await assert.rejects(o.runVerifier(input("verify")),ReviewBudgetError);
    assert.equal(o.signal.aborted,true);
    return {complete:true};
  }),/turn budget exhausted/);
  assert.equal(dispatched,1);
});
test("deadline signals active adapter and rejects its late result",async()=>{
  await assert.rejects(withReviewBudget({reviewBudget:{deadlineMs:20},runSession:async ({signal})=>{
    await new Promise(resolve=>signal.addEventListener("abort",resolve,{once:true}));
    return {};
  }},async o=>{await o.runSession(input());return {complete:true};}),/deadline exceeded/);
});
test("parent cancellation propagates and invalid budgets fail before dispatch",async()=>{
  const c=new AbortController();c.abort(Error("cancelled by user"));
  await assert.rejects(withReviewBudget({signal:c.signal,runSession:async()=>{}},async()=>{}),/cancelled by user/);
  for(const value of [null,[],{maxTurns:0},{maxTurns:1.5},{deadlineMs:-1},{unknown:5}])assert.throws(()=>normalizeBudget(value),/Invalid review/);
  const same=async()=>{};
  await assert.rejects(withReviewBudget({runSession:same,runVerifier:same},async()=>{}),/separate session/);
});

test("aggregate budget includes the independent council and rejects reused adapters",async()=>{
  const primary=async()=>({});
  const council=async()=>({});
  await assert.rejects(withReviewBudget({runSession:primary,runCouncil:primary},async()=>{}),/separate review session/);
  const result=await withReviewBudget({runSession:primary,runCouncil:council,reviewBudget:{maxTurns:2}},async o=>{
    await o.runSession(input());await o.runCouncil(input());return {complete:true};
  });
  assert.equal(result.reviewUsage.attempted,2);
  await assert.rejects(withReviewBudget({runSession:primary,runCouncil:council,reviewBudget:{maxTurns:1}},async o=>{
    await o.runSession(input());await o.runCouncil(input());
  }),/turn budget exhausted/);
});
