"use strict";
const {runIsolatedCheck}=require("./sandbox");
const {openCheckout}=require("./checkout");
const MAX_OUTPUT=12000;
const MAX_CHECKS=4;
const presets={
  test:{label:"npm test (isolated)"},
  playwright:{label:"Playwright tests (isolated)"}
};

function tail(value){
  const bytes=Buffer.from(String(value??""));
  return bytes.subarray(Math.max(0,bytes.length-MAX_OUTPUT)).toString("utf8");
}
function normalizeCheckEvidence(items,head){
  if(!Array.isArray(items)||items.length>MAX_CHECKS)throw Error("Invalid check evidence");
  return items.map(item=>{
    if(!item||item.head!==head||typeof item.label!=="string"||item.label.length>120||
      !["passed","failed","unavailable","skipped"].includes(item.status)||
      (item.status==="passed"?item.exitCode!==0:item.status==="failed"?(!Number.isInteger(item.exitCode)||item.exitCode===0):item.exitCode!==null))throw Error("Check evidence does not match the checkout");
    return {head,label:item.label,status:item.status,exitCode:item.exitCode,output:tail(item.output)};
  });
}

// Never execute commands requested by GPT. Only fixed, explicitly selected
// checks run in an isolated container; never silently execute on the host.
async function runApprovedChecks({directory,baseRef,checks=[],approveCheck,signal,execute=runIsolatedCheck}){
  if(!Array.isArray(checks)||checks.length>MAX_CHECKS||
    new Set(checks).size!==checks.length||checks.some(name=>!Object.hasOwn(presets,name)))
    throw Error("Select only supported local checks");
  if(!checks.length)return [];
  if(typeof approveCheck!=="function")throw Error("Local test execution requires explicit approval");
  const index=await openCheckout(directory,baseRef);
  const results=[];
  for(const name of checks){
    signal?.throwIfAborted();
    await index.assertCurrent();
    const preset=presets[name],label=preset.label;
    const item={head:index.head,label,exitCode:null,output:""};
    if(await approveCheck({name,label,root:index.root,head:index.head,
      warning:"Runs tracked repository code in an offline disposable local Docker container. No Codex is invoked."})!==true){
      results.push({...item,status:"skipped"});continue;
    }
    signal?.throwIfAborted();
    await index.assertCurrent();
    try{
      const result=await execute({root:index.root,head:index.head,check:name,signal});
      results.push({...item,status:"passed",exitCode:0,output:tail([result.stdout,result.stderr].filter(Boolean).join("\n"))});
    }catch(error){
      signal?.throwIfAborted();
      const exitCode=Number.isInteger(error.code)?error.code:null;
      results.push({...item,status:exitCode===null?"unavailable":"failed",exitCode,
        output:tail([error.stdout,error.stderr,exitCode===null?"Check could not complete (missing executable, timeout, or output limit).":""].filter(Boolean).join("\n"))});
    }
    await index.assertCurrent();
  }
  return normalizeCheckEvidence(results,index.head);
}
module.exports={runApprovedChecks,normalizeCheckEvidence};
