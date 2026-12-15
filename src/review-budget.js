"use strict";
const {performance}=require("node:perf_hooks");
const kinds=new Set(["understand","review","verify","reproduce","summary"]);
function normalizeBudget(value){
  if(value===undefined)return {};
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!["maxTurns","deadlineMs"].includes(k)))throw Error("Invalid review budget");
  for(const [key,max] of [["maxTurns",100000],["deadlineMs",24*60*60*1000]]){
    if(value[key]!==undefined&&(!Number.isSafeInteger(value[key])||value[key]<1||value[key]>max))throw Error("Invalid review "+key);
  }
  return {maxTurns:value.maxTurns,deadlineMs:value.deadlineMs};
}
class ReviewBudgetError extends Error{
  constructor(message){super(message);this.name="ReviewBudgetError";}
}
// Wrap logical adapter calls, not provider HTTP requests. Browser replay,
// internal provider retries and billing are deliberately not inferred.
async function withReviewBudget(options,execute){
  const limits=normalizeBudget(options.reviewBudget);
  const {signal:parent,runSession,runVerifier,runCouncil}=options;
  if(typeof runSession!=="function")throw Error("Sweetiebot session adapter required");
  if(runVerifier===runSession)throw Error("Verifier must be a separate session adapter");
  if(runVerifier!==undefined&&runVerifier!==null&&typeof runVerifier!=="function")throw Error("Invalid verifier adapter");
  if(runCouncil!==undefined&&(typeof runCouncil!=="function"||runCouncil===runSession||runCouncil===runVerifier))throw Error("Council requires a separate review session adapter");
  parent?.throwIfAborted();
  const controller=new AbortController(),signal=controller.signal,start=performance.now();
  const cancel=()=>controller.abort(parent.reason);
  parent?.addEventListener("abort",cancel,{once:true});
  const timeout=limits.deadlineMs===undefined?undefined:setTimeout(()=>controller.abort(new ReviewBudgetError("Review deadline exceeded")),limits.deadlineMs);
  const stats={attempted:0,returned:0,failed:0,promptBytes:0,responseBytes:0,byKind:{}};
  function check(){
    if(limits.deadlineMs!==undefined&&performance.now()-start>=limits.deadlineMs&&!signal.aborted)
      controller.abort(new ReviewBudgetError("Review deadline exceeded"));
    signal.throwIfAborted();
  }
  function wrap(adapter){
    if(!adapter)return undefined;
    return async input=>{
      check();
      if(limits.maxTurns!==undefined&&stats.attempted>=limits.maxTurns){
        controller.abort(new ReviewBudgetError("Review turn budget exhausted"));check();
      }
      const kind=kinds.has(input.kind)?input.kind:"other";
      const row=stats.byKind[kind]??={attempted:0,returned:0,failed:0,promptBytes:0,responseBytes:0};
      const bytes=Buffer.byteLength(input.prompt);
      stats.attempted++;row.attempted++;stats.promptBytes+=bytes;row.promptBytes+=bytes;
      try{
        const answer=await adapter({...input,signal});
        check();
        const encoded=typeof answer==="string"?answer:JSON.stringify(answer);
        if(typeof encoded!=="string")throw Error("Invalid adapter response");
        const size=Buffer.byteLength(encoded);
        stats.responseBytes+=size;row.responseBytes+=size;stats.returned++;row.returned++;
        return answer;
      }catch(error){stats.failed++;row.failed++;check();throw error;}
    };
  }
  try{
    const result=await execute({...options,signal,runSession:wrap(runSession),runVerifier:wrap(runVerifier),runCouncil:wrap(runCouncil)});
    check();
    return {...result,reviewUsage:{...stats,elapsedMs:Math.round(performance.now()-start),
      limits,providerTokens:null,billedCost:null,
      caveat:"Logical adapter calls and input/output UTF-8 byte counts, not actual transmitted payloads, provider usage, token estimates or billing. Returned responses may fail later validation."}};
  }catch(error){check();throw error;}
  finally{clearTimeout(timeout);parent?.removeEventListener("abort",cancel);}
}
module.exports={withReviewBudget,normalizeBudget,ReviewBudgetError};
