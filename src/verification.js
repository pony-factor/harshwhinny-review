"use strict";
const {randomUUID}=require("node:crypto");
const MAX=96*1024,CONTEXT=20*1024,MAX_ROUNDS=4;
function bounded(value,limit=MAX){
  const encoded=JSON.stringify(value);
  if(typeof encoded!=="string"||Buffer.byteLength(encoded)>limit)throw Error("Verification evidence exceeds budget");
  return encoded;
}
// Exact complete source lines, not substrings or fuzzy matches. Git objects
// are read by the same protected snapshot reader used by the main review.
async function checkQuotes(index,quotes,signal){
  if(!Array.isArray(quotes)||quotes.length<1||quotes.length>4)throw Error("Invalid independent verification quotes");
  const checked=[];
  for(const quote of quotes){
    signal?.throwIfAborted();
    if(!quote||typeof quote.path!=="string"||!quote.path||!["base","head"].includes(quote.version)||
      !Number.isSafeInteger(quote.line)||quote.line<1||typeof quote.text!=="string"||
      !quote.text.trim()||quote.text.length>2000||quote.text.includes("\n"))
      throw Error("Invalid independent verification quote");
    const source=await index.read(quote.path,quote.version);
    if(source.omitted||typeof source.text!=="string"||source.text.split("\n")[quote.line-1]!==quote.text)return null;
    checked.push({path:quote.path,version:quote.version,line:quote.line,text:quote.text});
  }
  return checked;
}
async function verifyFindings({index,findings,runVerifier,retrieveContext,signal}){
  if(typeof runVerifier!=="function")throw Error("Independent verification session required");
  const verified=[],rejected=[],confirmations=[],sessionId=randomUUID();
  let round=0;
  for(const finding of findings){
    signal?.throwIfAborted();
    const change=await index.patch(finding.path);
    if(change.omitted||!change.lines.has(finding.side+":"+finding.line))throw Error("Finding anchor no longer verified");
    const version=finding.side==="LEFT"?"base":"head";
    const source=await index.read(finding.path,version);
    if(source.omitted||typeof source.text!=="string")throw Error("Finding source unavailable");
    const lines=source.text.split("\n");
    const start=Math.max(1,finding.line-25),end=finding.line+25;
    const evidence={head:index.head,base:index.base,ancestor:index.ancestor,finding,patch:change.patch,
      surroundingSource:{path:finding.path,version,startLine:start,text:lines.slice(start-1,end).join("\n").slice(0,12000)}};
    const context=[];
    let done=false;
    for(let attempt=0;attempt<MAX_ROUNDS;attempt++){
      signal?.throwIfAborted();
      const requestHint=typeof retrieveContext==="function"?
        " If evidence is insufficient, request up to four read-only context items using {requests:[{path,startLine,endLine,version?,repository?} or {query,offset,repository?} or {listPrefix,offset,version?,repository?} or {symbol} or {semanticQuery} or {checkIndex}]}. No commands.":"";
      const answer=await runVerifier({kind:"verify",sessionId,round:round++,signal,
        prompt:"Independently challenge the proposed review finding against this untrusted evidence. Do not assume the first reviewer is right. Reject uncertain, speculative, non-actionable, or contradicted findings. Do not invent tests or change the finding. A confirmed finding must include 1-4 exact complete source lines (including original whitespace) from the local repository, with path, version (head or base), and one-based line. Quotes are mechanically checked, not proof of the reasoning. Quote only relevant code you have actually seen; for a rejection quotes are unnecessary. Return JSON {confirmed:boolean,reason:string,quotes?:[{path,version,line,text}]}."+requestHint+"\n"+bounded({...evidence,context})});
      const data=typeof answer==="string"?(Buffer.byteLength(answer)>MAX?null:JSON.parse(answer)):answer;
      if(!data||typeof data!=="object"||Array.isArray(data))throw Error("Invalid independent verification result");
      bounded(data);
      if(data.requests!==undefined){
        if(typeof retrieveContext!=="function"||!Array.isArray(data.requests)||!data.requests.length||data.requests.length>4||
          data.confirmed!==undefined||attempt===MAX_ROUNDS-1)throw Error("Invalid or exhausted verification context requests");
        for(const request of data.requests){
          signal?.throwIfAborted();
          const item=await retrieveContext(request);
          const next={request,result:item};
          if(Buffer.byteLength(JSON.stringify([...context,next]))>CONTEXT){
            // No silently truncated evidence, and never exceed the replay budget.
            if(!context.some(x=>x.omitted))context.push({omitted:"Verification context budget exhausted"});
            break;
          }
          context.push(next);
        }
        continue;
      }
      if(typeof data.confirmed!=="boolean"||typeof data.reason!=="string"||!data.reason.trim()||data.reason.length>2000)
        throw Error("Invalid independent verification result");
      if(data.confirmed){
        const quotes=await checkQuotes(index,data.quotes,signal);
        if(quotes){
          verified.push(finding);
          confirmations.push({finding,reason:data.reason,quotes});
        }else rejected.push({finding,reason:"Quoted source did not match the exact Git snapshot"});
      }else rejected.push({finding,reason:data.reason});
      done=true;break;
    }
    if(!done)throw Error("Verification context rounds exhausted");
  }
  return {verified,rejected,confirmations};
}
module.exports={verifyFindings,checkQuotes};
