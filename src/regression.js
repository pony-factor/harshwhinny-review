"use strict";
const {openCheckout}=require("./checkout");
const {runIsolatedCheck}=require("./sandbox");
const CHECKS=new Set(["test","playwright"]);
function output(value){const b=Buffer.from(String(value??""));return b.subarray(Math.max(0,b.length-6000)).toString("utf8");}
function classification(base,head){
  if(base.status==="unavailable"||head.status==="unavailable"||base.status==="skipped"||head.status==="skipped")return "inconclusive";
  if(base.status==="passed"&&head.status==="failed")return "regression-reproduced";
  if(base.status==="failed"&&head.status==="passed")return "failure-resolved";
  if(base.status==="failed"&&head.status==="failed")return "failure-on-both";
  return "no-failure-reproduced";
}
function normalizeReproductions(items,head,ancestor){
  if(!Array.isArray(items)||items.length>2)throw Error("Invalid regression evidence");
  return items.map(item=>{
    if(!CHECKS.has(item?.check)||item.head!==head||item.ancestor!==ancestor)throw Error("Regression evidence does not match review revisions");
    const normalize=side=>{
      if(!side||!["passed","failed","unavailable","skipped"].includes(side.status)||
        (side.status==="passed"?side.exitCode!==0:side.status==="failed"?(!Number.isInteger(side.exitCode)||side.exitCode===0):side.exitCode!==null))throw Error("Invalid regression result");
      return {status:side.status,exitCode:side.exitCode,output:output(side.output)};
    };
    const before=normalize(item.before),after=normalize(item.after);
    return {check:item.check,head,ancestor,before,after,classification:classification(before,after)};
  });
}
async function reproduceRegressions({directory,baseRef,checks=[],approve,signal,execute=runIsolatedCheck}){
  if(!Array.isArray(checks)||checks.length>2||new Set(checks).size!==checks.length||checks.some(x=>!CHECKS.has(x)))throw Error("Unsupported reproduction check");
  if(!checks.length)return [];
  if(typeof approve!=="function")throw Error("Regression reproduction requires explicit approval");
  const index=await openCheckout(directory,baseRef);
  const results=[];
  for(const check of checks){
    signal?.throwIfAborted();await index.assertCurrent();
    const item={check,head:index.head,ancestor:index.ancestor};
    const skipped={status:"skipped",exitCode:null,output:""};
    if(await approve({...item,warning:"Run the selected existing repository tests against the common ancestor and current HEAD in separate offline containers."})!==true){
      results.push({...item,before:skipped,after:skipped});continue;
    }
    async function run(head){
      signal?.throwIfAborted();await index.assertCurrent();
      try{
        const result=await execute({root:index.root,head,check,signal});
        return {status:"passed",exitCode:0,output:output([result.stdout,result.stderr].filter(Boolean).join("\n"))};
      }catch(error){
        signal?.throwIfAborted();
        const code=Number.isInteger(error.code)?error.code:null;
        return {status:code===null?"unavailable":"failed",exitCode:code,output:output([error.stdout,error.stderr].filter(Boolean).join("\n"))};
      }
    }
    const before=await run(index.ancestor),after=await run(index.head);
    results.push({...item,before,after});
  }
  await index.assertCurrent();
  return normalizeReproductions(results,index.head,index.ancestor);
}
module.exports={reproduceRegressions,normalizeReproductions};
