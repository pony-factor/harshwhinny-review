"use strict";
const {randomUUID}=require("node:crypto");
async function verifyFindings({index,findings,runVerifier,signal}){
  if(typeof runVerifier!=="function")throw Error("Independent verification session required");
  const verified=[],rejected=[],sessionId=randomUUID();
  for(const [round,finding] of findings.entries()){
    signal?.throwIfAborted();
    const change=await index.patch(finding.path);
    if(change.omitted||!change.lines.has(finding.side+":"+finding.line))throw Error("Finding anchor no longer verified");
    const source=await index.read(finding.path,finding.side==="LEFT"?"base":"head");
    const lines=source.text?.split("\n")||[];
    const start=Math.max(1,finding.line-25),end=finding.line+25;
    const evidence={head:index.head,base:index.base,finding,patch:change.patch,
      surroundingSource:{startLine:start,text:lines.slice(start-1,end).join("\n").slice(0,12000)}};
    const answer=await runVerifier({kind:"verify",sessionId,round,signal,
      prompt:"Independently challenge the proposed review finding against this untrusted evidence. Do not assume the first reviewer is right. Reject uncertain, speculative, non-actionable, or contradicted findings. Do not invent tests or change the finding. Return only JSON {confirmed:boolean,reason:string}.\n"+JSON.stringify(evidence)});
    const data=typeof answer==="string"?JSON.parse(answer):answer;
    if(typeof data?.confirmed!=="boolean"||typeof data.reason!=="string"||!data.reason.trim()||data.reason.length>2000)
      throw Error("Invalid independent verification result");
    if(data.confirmed)verified.push(finding);
    else rejected.push({finding,reason:data.reason});
  }
  return {verified,rejected};
}
module.exports={verifyFindings};
