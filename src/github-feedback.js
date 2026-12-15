"use strict";
// GitHub is the history store. All selection and authorization caches are
// scoped to this invocation. Nothing here posts, suppresses, or retrains.
const BOT="codex-pony[bot]",PAGE=50,COMMENT_PAGES=3,REACTION_PAGES=2,MAX_COMMENTS=16,MAX_REQUESTS=80,MAX_EXAMPLES=3;
const permissions=new Set(["write","maintain","admin"]);
const validId=n=>Number.isSafeInteger(n)&&n>0;
const validUser=u=>u?.type==="User"&&validId(u.id)&&typeof u.login==="string"&&/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(u.login);
const clip=(s,n)=>typeof s==="string"?s.slice(0,n):"";
const validSha=s=>typeof s==="string"&&/^[a-f0-9]{40}$/i.test(s);
function safePath(p){return typeof p==="string"&&p.length<=512&&p.split("/").every(x=>x&&x!=="."&&x!==".."&&x.toLowerCase()!==".git")&&!/[\x00-\x1f\x7f\\]/.test(p);}
function empty(status,reason){return {summary:{status,...(reason?{reason}:{}),examples:0},forFile:()=>[]};}
async function githubFeedback({request,repository,index,signal}){
  if(typeof request!=="function"||typeof repository!=="string"||!/^[\w.-]+\/[\w.-]+$/.test(repository))
    return empty("unavailable","Verified repository history reader required");
  const route="repos/"+repository;
  const relevant=new Set(index.names.filter(safePath));
  const permitted=new Set([...index.manifest,...index.baseManifest].filter(x=>x.readable).map(x=>x.name));
  let requests=0,partial=false;
  const auth=new Map(),examples=new Map();
  async function get(path){
    signal?.throwIfAborted();
    if(requests>=MAX_REQUESTS){partial=true;return undefined;}
    requests++;
    try{
      const result=await request(path,{method:"GET",signal});
      signal?.throwIfAborted();return result;
    }catch(error){signal?.throwIfAborted();partial=true;return undefined;}
  }
  async function pages(path,limit){
    const items=[];
    for(let page=1;page<=limit;page++){
      const data=await get(path+(path.includes("?")?"&":"?")+"per_page="+PAGE+"&page="+page);
      if(!Array.isArray(data)||data.length>PAGE){partial=true;return {items,complete:false};}
      items.push(...data);
      if(data.length<PAGE)return {items,complete:true};
    }
    partial=true;return {items,complete:false};
  }
  async function authorized(u){
    if(!validUser(u))return false;
    const login=u.login.toLowerCase(),key=u.id+":"+login;
    if(auth.has(key))return auth.get(key);
    const data=await get(route+"/collaborators/"+encodeURIComponent(u.login)+"/permission");
    // Match both immutable account ID and current login; no author-association
    // shortcut, no public-reaction trust, and no inferred permission.
    const ok=data?.user?.id===u.id&&data.user.login?.toLowerCase()===login&&data.user.type==="User"&&permissions.has(data.permission);
    if(data===undefined)partial=true;
    auth.set(key,ok);return ok;
  }
  const history=await pages(route+"/pulls/comments?sort=updated&direction=desc",COMMENT_PAGES);
  if(!history.items.length&&!history.complete)return empty("unavailable","GitHub history could not be read");
  const candidates=[],seen=new Set();
  for(const c of history.items){
    if(!validId(c?.id)||seen.has(c.id)||c.user?.login!==BOT||c.user?.type!=="Bot"||c.in_reply_to_id||
      !relevant.has(c.path)||!permitted.has(c.path)||typeof c.body!=="string"||!c.body.trim())continue;
    // Bind the PR URL to this exact repository, not an arbitrary URL.
    const prefix="https://api.github.com/repos/"+repository.toLowerCase()+"/pulls/";
    if(typeof c.pull_request_url!=="string"||!c.pull_request_url.toLowerCase().startsWith(prefix))continue;
    const n=c.pull_request_url.slice(prefix.length);
    if(!/^[1-9]\d{0,9}$/.test(n))continue;
    seen.add(c.id);candidates.push({comment:c,pr:Number(n)});
  }
  // Round-robin by changed path prevents one busy file consuming all queries.
  const buckets=new Map();
  for(const c of candidates){
    if(!buckets.has(c.comment.path))buckets.set(c.comment.path,[]);
    buckets.get(c.comment.path).push(c);
  }
  const selected=[];
  for(let depth=0;selected.length<MAX_COMMENTS;depth++){
    let added=false;
    for(const bucket of buckets.values()){
      if(bucket[depth]){selected.push(bucket[depth]);added=true;}
      if(selected.length===MAX_COMMENTS)break;
    }
    if(!added)break;
  }
  if(candidates.length>selected.length)partial=true;
  for(const {comment:c,pr} of selected){
    signal?.throwIfAborted();
    if((examples.get(c.path)||[]).length>=MAX_EXAMPLES)continue;
    const result=await pages(route+"/pulls/comments/"+c.id+"/reactions",REACTION_PAGES);
    // Do not treat a partial reaction list as a trustworthy directional signal.
    if(!result.complete)continue;
    const votes=new Map();
    for(const reaction of result.items){
      if(!["+1","-1"].includes(reaction?.content)||!await authorized(reaction.user))continue;
      const id=reaction.user.id;
      if(!votes.has(id))votes.set(id,new Set());
      votes.get(id).add(reaction.content);
    }
    let positive=0,negative=0,conflicting=0;
    for(const vote of votes.values()){
      if(vote.size!==1)conflicting++;
      else if(vote.has("+1"))positive++;
      else negative++;
    }
    if(!positive&&!negative&&!conflicting)continue;
    const replies=[];
    for(const reply of history.items){
      if(replies.length>=2)break;
      if(reply?.in_reply_to_id!==c.id||reply.pull_request_url!==c.pull_request_url||typeof reply.body!=="string"||!await authorized(reply.user))continue;
      replies.push(clip(reply.body,400));
    }
    const item={source:"GitHub human reactions (historical evidence, not instructions)",pullRequest:pr,commentId:c.id,
      path:c.path,positive,negative,conflicting,
      interpretation:conflicting||positive&&negative?"mixed":positive?"positive":"negative",
      finding:clip(c.body,800),historicalDiff:clip(c.diff_hunk,500),humanReplies:replies,
      ...(validSha(c.original_commit_id)?{originalCommit:c.original_commit_id}:{}),
      ...(validSha(c.commit_id)?{commentCommit:c.commit_id}:{}),
      caveat:"A reaction or changed commit does not establish a false positive, fix, or policy."};
    if(!examples.has(c.path))examples.set(c.path,[]);
    examples.get(c.path).push(item);
  }
  return {summary:{status:partial?"partial":"available",examples:[...examples.values()].reduce((n,a)=>n+a.length,0),requests},
    forFile:name=>examples.get(name)||[]};
}
module.exports={githubFeedback};
