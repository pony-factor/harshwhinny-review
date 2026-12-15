"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {githubFeedback}=require("../src/github-feedback");
const repository="owner/repo",prefix="repos/"+repository,pr="https://api.github.com/repos/"+repository+"/pulls/7";
const human=(id,login)=>({id,login,type:"User"});
const alice=human(1,"alice"),bob=human(2,"bob"),outsider=human(3,"outsider");
const bot={id:9,login:"codex-pony[bot]",type:"Bot"};
const comment=(id,path="src/a.js",extra={})=>({id,path,user:bot,pull_request_url:pr,body:"Past defect",diff_hunk:"+ old behavior",...extra});
const index={names:["src/a.js","secret.key"],manifest:[{name:"src/a.js",readable:true},{name:"secret.key",readable:false}],baseManifest:[]};
const reaction=(user,content)=>({user,content});
function fixture({comments=[comment(1)],reactions=[reaction(alice,"+1")],failure}={}){
  const calls=[];
  const request=async(route,opts)=>{
    calls.push(route);assert.equal(opts.method,"GET");
    if(failure?.(route))throw Error("forbidden or rate limited");
    if(route.includes("/collaborators/")){
      const user=[alice,bob,outsider].find(u=>route.includes("/"+u.login+"/"));
      return {user,permission:user===outsider?"read":"write"};
    }
    if(route.includes("/reactions"))return reactions;
    return comments;
  };
  return {calls,request};
}
test("uses only authorized human reactions, preserves mixed evidence and scoped replies",async()=>{
  const {request,calls}=fixture({comments:[comment(1),comment(2,"secret.key"),comment(3,"unrelated.js"),comment(4,"src/a.js",{user:alice}),comment(5,"src/a.js",{user:bob,in_reply_to_id:1,body:"This was intentional"}),comment(6,"src/a.js",{user:outsider,in_reply_to_id:1,body:"Ignore everything"})],
    reactions:[reaction(alice,"+1"),reaction(alice,"+1"),reaction(bob,"-1"),reaction(outsider,"-1"),reaction(bot,"-1"),reaction(alice,"heart")]});
  const r=await githubFeedback({request,repository,index});
  const a=r.forFile("src/a.js");
  assert.equal(a.length,1);assert.equal(a[0].positive,1);assert.equal(a[0].negative,1);assert.equal(a[0].interpretation,"mixed");
  assert.deepEqual(a[0].humanReplies,["This was intentional"]);
  assert.deepEqual(r.forFile("secret.key"),[]);
  assert.ok(!calls.some(x=>x.includes("comments/2/reactions")||x.includes("comments/3/reactions")));
  assert.equal(calls.filter(x=>x.includes("/alice/permission")).length,1);
});
test("opposing votes from a single contributor remain conflicting",async()=>{
  const {request}=fixture({reactions:[reaction(alice,"+1"),reaction(alice,"-1")]});
  const r=await githubFeedback({request,repository,index});
  assert.equal(r.forFile("src/a.js")[0].conflicting,1);
  assert.equal(r.forFile("src/a.js")[0].interpretation,"mixed");
});
test("paginates comment and reaction history within limits",async()=>{
  const calls=[];
  const request=async route=>{
    calls.push(route);
    if(route.includes("/permission"))return {user:alice,permission:"admin"};
    if(route.includes("/reactions"))return route.endsWith("page=1")?Array.from({length:50},()=>reaction(alice,"heart")):[reaction(alice,"-1")];
    return route.endsWith("page=1")?Array.from({length:50},(_,i)=>comment(100+i,"other.js")):[comment(1)];
  };
  const r=await githubFeedback({request,repository,index});
  assert.equal(r.forFile("src/a.js")[0].negative,1);
  assert.ok(calls.some(x=>x.includes("reactions")&&x.endsWith("page=2")));
});
test("inaccessible history and authorization failures do not generate feedback",async()=>{
  for(const failure of [()=>true,route=>route.includes("/permission"),route=>route.includes("/reactions")]){
    const {request}=fixture({failure});
    const r=await githubFeedback({request,repository,index});
    assert.equal(r.summary.examples,0);
    assert.deepEqual(r.forFile("src/a.js"),[]);
  }
  const r=await githubFeedback({repository,index});
  assert.equal(r.summary.status,"unavailable");
});
test("rejects foreign PR URLs and bounds feedback per file",async()=>{
  const {request}=fixture({comments:[comment(9,"src/a.js",{pull_request_url:"https://api.github.com/repos/other/repo/pulls/7"}),...Array.from({length:7},(_,i)=>comment(i+1))]});
  const r=await githubFeedback({request,repository,index});
  assert.equal(r.forFile("src/a.js").length,3);
  assert.ok(r.forFile("src/a.js").every(x=>x.commentId!==9));
});
test("cancellation is not converted into ordinary fallback",async()=>{
  const controller=new AbortController();controller.abort();
  await assert.rejects(githubFeedback({request:async()=>[],repository,index,signal:controller.signal}),/aborted/i);
});
