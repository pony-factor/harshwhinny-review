"use strict";
const {normalizeCheckEvidence}=require("./checks");
const {normalizeReproductions}=require("./regression");
const {normalizeFindingReproductions}=require("./finding-reproduction");
const {assessmentMarkdown}=require("./assessment");
const {findingPrefix}=require("./finding-quality");
// Pass Kefania's verified codex-pony App request, never a CLI or user fallback.
async function publishReview({request,repository,number,review}){
  if(typeof request!=="function"||!/^[\w.-]+\/[\w.-]+$/.test(repository)||!Number.isSafeInteger(number)||number<1||
    !review?.complete||!Array.isArray(review.findings)||!Array.isArray(review.omitted)||review.omitted.length||
    review.reviewed!==review.total||!/^[a-f0-9]{40}$/i.test(review.head||"")||!/^[a-f0-9]{40}$/i.test(review.base||""))
    throw Error("Only complete revision-bound reviews may be published");
  const assessment=assessmentMarkdown(review.assessment);
  for(const finding of review.findings){
    if(finding.startLine!==undefined&&(finding.side!=="RIGHT"||typeof finding.suggestion!=="string"||!finding.suggestion.trim()||!Number.isSafeInteger(finding.startLine)||!Number.isSafeInteger(finding.line)||finding.startLine<1||finding.startLine>=finding.line||finding.line-finding.startLine>=20))throw Error("Invalid suggestion range");
  }
  const prefixes=review.findings.map(findingPrefix);
  const qualitySummary=review.findingQuality?"\n\nFinding triage: "+review.findingQuality.duplicates.length+" duplicate(s) removed; "+review.findingQuality.deferred.length+" low-confidence minor finding(s) retained locally. AI confidence is not a calibrated probability.":"";
  const checks=normalizeCheckEvidence(review.checkEvidence??[],review.head);
  const testSummary=checks.length?checks.map(item=>"- "+item.label+": "+item.status+(item.exitCode===null?"":" (exit "+item.exitCode+")")).join("\n"):"No local checks supplied.";
  const reproductions=normalizeReproductions(review.regressionEvidence??[],review.head,review.ancestor);
  const reproductionSummary=reproductions.length?"\n\n### Regression reproduction\n\n"+reproductions.map(x=>"- "+x.check+": "+x.before.status+" → "+x.after.status+" ("+x.classification+")").join("\n"):"";
  const probes=normalizeFindingReproductions(review.findingReproductions??[],{head:review.head,ancestor:review.ancestor,findings:review.findings});
  const probeSummary=probes.length?"\n\n### Targeted regression probes (experimental)\n\n"+probes.map(x=>"- "+JSON.stringify(x.path)+":"+x.line+" ("+x.side+"): "+x.classification+(x.probeHash?"; probe "+x.probeHash.slice(0,12):"")).join("\n"):"";
  const route="repos/"+repository+"/pulls/"+number;
  async function check(){
    const pr=await request(route);
    if(pr.state!=="open"||pr.head?.sha!==review.head||pr.base?.sha!==review.base)throw Error("PR revisions changed");
  }
  await check();
  const marker="<!-- harshwhinny-review:"+review.head+":"+review.base+" -->";
  for(let page=1;page<=20;page++){
    const prior=await request(route+"/reviews?per_page=100&page="+page);
    if(!Array.isArray(prior))throw Error("Unable to check duplicate reviews");
    if(prior.some(x=>x.user?.login==="codex-pony[bot]"&&x.body?.includes(marker)))return {existing:true};
    if(prior.length<100)break;
    if(page===20)throw Error("Review history exceeds verification limit");
  }
  await check();
  const fence=String.fromCharCode(96).repeat(3);
  return request(route+"/reviews",{method:"POST",body:{commit_id:review.head,event:"COMMENT",
    body:review.summary+assessment+"\n\nReviewed "+review.reviewed+" of "+review.total+" changed files.\n\n### Recorded local checks\n\n"+testSummary+reproductionSummary+probeSummary+qualitySummary+"\n\n"+marker,
    comments:review.findings.map((x,index)=>({path:x.path,side:x.side,line:x.line,
      ...(x.startLine===undefined?{}:{start_line:x.startLine,start_side:"RIGHT"}),
      body:prefixes[index]+x.body+(x.suggestion?"\n\n"+fence+"suggestion\n"+x.suggestion+"\n"+fence:"")}))}});
}
module.exports={publishReview};
