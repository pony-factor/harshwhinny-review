"use strict";
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const path=require("node:path");
const {openCheckout}=require("./checkout");
const exec=promisify(execFile);
const MAX_OUTPUT=12000;
const MAX_CHECKS=4;
const presets={
  test:{label:"npm test",command:()=>process.platform==="win32"?"npm.cmd":"npm",args:()=>["test"]},
  playwright:{label:"Playwright tests (installed locally)",command:()=>process.execPath,
    args:root=>[path.join(root,"node_modules","@playwright","test","cli.js"),"test"]}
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
// local checks may run. Repository tests are executable code, NOT sandboxed;
// approval must explain that they run with the user's local permissions.
async function runApprovedChecks({directory,baseRef,checks=[],approveCheck,signal,execute=exec}){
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
      warning:"Runs repository code locally with your user permissions; this is not a sandbox. No Codex is invoked."})!==true){
      results.push({...item,status:"skipped"});continue;
    }
    signal?.throwIfAborted();
    await index.assertCurrent();
    try{
      const result=await execute(preset.command(),preset.args(index.root),{
        cwd:index.root,timeout:5*60*1000,maxBuffer:2*1024*1024,signal,
        env:{...process.env,CI:"1",npm_config_offline:"true"},shell:false});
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
