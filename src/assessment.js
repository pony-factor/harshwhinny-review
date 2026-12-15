"use strict";
const risks=new Set(["low","medium","high","unknown"]);
const security=new Set(["concerns identified","none identified","unknown"]);
const tests=new Set(["gaps identified","none identified","unknown"]);
function normalizeAssessment(value){
  if(value===undefined)return undefined;
  if(!value||typeof value!=="object"||Array.isArray(value)||
    !Number.isInteger(value.effort)||value.effort<1||value.effort>5||
    !risks.has(value.risk)||!security.has(value.security)||!tests.has(value.testCoverage))
    throw Error("Invalid review assessment");
  return {effort:value.effort,risk:value.risk,security:value.security,testCoverage:value.testCoverage};
}
function assessmentMarkdown(value){
  const a=normalizeAssessment(value);
  if(!a)return "";
  return "\n\n### Reviewer assessment (AI estimate)\n\n"+
    "- Human review effort: "+a.effort+"/5\n"+
    "- Change risk: "+a.risk+"\n"+
    "- Security concerns: "+a.security+"\n"+
    "- Test coverage gaps: "+a.testCoverage+"\n\n"+
    "These estimates are not a security audit, test execution result, or merge approval.";
}
module.exports={normalizeAssessment,assessmentMarkdown};
