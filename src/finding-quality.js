"use strict";
const order=new Map([["blocker",0],["warning",1],["suggestion",2],["nitpick",3]]);
function findingMetadata(item){
  if(item.severity!==undefined&&!order.has(item.severity))throw Error("Invalid finding severity");
  if(item.confidence!==undefined&&(typeof item.confidence!=="number"||!Number.isFinite(item.confidence)||item.confidence<0||item.confidence>1))throw Error("Invalid finding confidence");
  return {...(item.severity===undefined?{}:{severity:item.severity}),...(item.confidence===undefined?{}:{confidence:item.confidence})};
}
function rank(a,b){
  return (order.get(a.severity)??1)-(order.get(b.severity)??1)||(b.confidence??0)-(a.confidence??0);
}
function similar(a,b){
  // Restrict duplicate matching to identical anchors, severity, and proposed code.
  // Never conflate different call sites or incompatible fixes.
  if(a.path!==b.path||a.side!==b.side||a.line!==b.line||a.startLine!==b.startLine||a.severity!==b.severity||a.suggestion!==b.suggestion)return false;
  if(a.body===b.body)return true;
  const normalize=s=>s.replace(/\s+/g," ").trim();
  return normalize(a.body)===normalize(b.body);
}
function prioritizeFindings(findings,{verified=false}={}){
  const kept=[],duplicates=[],deferred=[];
  for(const finding of [...findings].sort(rank)){
    findingMetadata(finding);
    const duplicate=kept.find(prior=>similar(prior,finding));
    if(duplicate){duplicates.push({finding,duplicateOf:duplicate});continue;}
    kept.push(finding);
  }
  const selected=kept.filter(finding=>{
    if(!verified&&["suggestion","nitpick"].includes(finding.severity)&&finding.confidence!==undefined&&finding.confidence<0.6){
      deferred.push(finding);return false;
    }
    return true;
  });
  return {selected,duplicates,deferred};
}
function findingPrefix(finding){
  const {severity,confidence}=findingMetadata(finding);
  if(severity===undefined&&confidence===undefined)return "";
  const parts=[];
  if(severity!==undefined)parts.push(severity);
  if(confidence!==undefined)parts.push("AI confidence "+Math.round(confidence*100)+"%");
  return "**"+parts.join(" · ")+"**\n\n";
}
module.exports={findingMetadata,prioritizeFindings,findingPrefix};
