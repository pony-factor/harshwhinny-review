"use strict";
const PAGE=50,MAX_PAGES=2,MAX_RESULTS=20,DEADLINE=15000;
const states=new Set(["queued","in_progress","completed","waiting","requested","pending"]);
const conclusions=new Set(["success","failure","neutral","cancelled","skipped","timed_out","action_required","stale","startup_failure"]);
const statusStates=new Set(["success","failure","error","pending"]);
const priority=x=>["failure","error","timed_out","action_required","startup_failure"].includes(x.result)?0:
  ["pending","queued","in_progress","waiting","requested","cancelled","stale"].includes(x.result)?1:2;
const label=s=>typeof s==="string"?s.replace(/[\x00-\x1f\x7f]/g," ").slice(0,120):"";
async function remoteChecks({index,repository,request,signal,deadlineMs=DEADLINE}){
  const result={status:"unavailable",head:index.head,checks:[],statuses:[],
    caveat:"Remote GitHub-reported metadata for HEAD at retrieval time, not locally executed tests, proof of correctness, or a merge verdict."};
  if(typeof request!=="function"||typeof repository!=="string"||!/^[\w.-]+\/[\w.-]+$/.test(repository)||!/^[a-f0-9]{40}$/i.test(index.head))return result;
  signal?.throwIfAborted();
  const controller=new AbortController(),cancel=()=>controller.abort(signal.reason);
  signal?.addEventListener("abort",cancel,{once:true});
  const timer=setTimeout(()=>controller.abort(Error("Remote CI retrieval deadline exceeded")),deadlineMs);
  let partial=false,successfulEndpoints=0;
  const root="repos/"+repository+"/commits/"+index.head;
  async function get(path){
    controller.signal.throwIfAborted();
    let stop;
    const stopped=new Promise((_,reject)=>{
      stop=()=>reject(controller.signal.reason);
      controller.signal.addEventListener("abort",stop,{once:true});
    });
    try{return await Promise.race([Promise.resolve().then(()=>request(path,{method:"GET",signal:controller.signal})),stopped]);}
    finally{controller.signal.removeEventListener("abort",stop);}
  }
  const checks=new Map(),statuses=new Map();
  try{
    for(const type of ["checks","statuses"]){
      let validEndpoint=false;
      for(let page=1;page<=MAX_PAGES;page++){
        try{
          const data=await get(root+(type==="checks"?"/check-runs?filter=latest&":"/status?")+"per_page="+PAGE+"&page="+page);
          const rows=type==="checks"?data?.check_runs:data?.statuses;
          if(!Array.isArray(rows)||rows.length>PAGE||!Number.isSafeInteger(data.total_count)||data.total_count<rows.length||
            (type==="statuses"&&data.sha!==index.head)){partial=true;break;}
          validEndpoint=true;
          for(const row of rows){
            if(type==="checks"){
              if(row?.head_sha!==index.head||!Number.isSafeInteger(row.id)||row.id<1||!states.has(row.status)||!label(row.name)||
                (row.status==="completed"&&!conclusions.has(row.conclusion))){partial=true;continue;}
              const item={name:label(row.name),app:label(row.app?.slug),status:row.status,result:row.status==="completed"?row.conclusion:row.status};
              if(!checks.has(row.id))checks.set(row.id,item);
            }else{
              if(!statusStates.has(row?.state)||!label(row.context)){partial=true;continue;}
              const name=label(row.context);
              if(!statuses.has(name))statuses.set(name,{name,result:row.state});
            }
          }
          if(data.total_count<=page*PAGE)break;
          if(rows.length<PAGE||page===MAX_PAGES){partial=true;break;}
        }catch(error){signal?.throwIfAborted();partial=true;break;}
      }
      if(validEndpoint)successfulEndpoints++;
      if(controller.signal.aborted)break;
    }
    const order=(a,b)=>priority(a)-priority(b)||(a.name<b.name?-1:a.name>b.name?1:0);
    result.checks=[...checks.values()].sort(order).slice(0,MAX_RESULTS);
    result.statuses=[...statuses.values()].sort(order).slice(0,MAX_RESULTS);
    if(checks.size>MAX_RESULTS||statuses.size>MAX_RESULTS)partial=true;
    result.status=successfulEndpoints===0?"unavailable":partial||successfulEndpoints!==2?"partial":"available";
    return result;
  }finally{clearTimeout(timer);signal?.removeEventListener("abort",cancel);}
}
module.exports={remoteChecks};
