"use strict";
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs/promises"),path=require("node:path");
const {codegraphImpact,containerArgs,normalizeGraph,impact,IMAGE}=require("../src/codegraph-core");
const {execFile}=require("node:child_process"),{promisify}=require("node:util");
const files=[{name:"src/core.ts",readable:true},{name:"src/caller.ts",readable:true},{name:".env",readable:false}];
function fixture(){
  return {head:"a".repeat(40),ancestor:"b".repeat(40),names:["src/core.ts"],manifest:files,baseManifest:files,
    read:async(name,version)=>{assert.notEqual(name,".env");return {text:version==="head"?"head":"base"};},assertCurrent:async()=>{}};
}
test("isolates an explicitly approved dependency build from host files and network",async()=>{
  const index=fixture(),roots=[],calls=[];
  const result=await codegraphImpact(index,{approveCodegraph:async info=>{assert.equal(info.image,IMAGE);return true;},endpoint:"unix:///var/run/docker.sock",execute:async(cmd,args)=>{
    assert.equal(cmd,"docker");calls.push(args);
    if(args.includes("rm"))return {};
    assert.ok(args.includes("--read-only"));assert.ok(args.includes("--pull"));assert.ok(args.includes("never"));
    assert.equal(args[args.indexOf("--network")+1],"none");
    const mount=args[args.indexOf("--mount")+1];
    const root=mount.split("source=")[1].split(",target=")[0];roots.push(root);
    assert.equal(await fs.readFile(path.join(root,"src/core.ts"),"utf8"),roots.length===1?"head":"base");
    await assert.rejects(fs.stat(path.join(root,".env")),/ENOENT/);
    return {stdout:JSON.stringify({nodes:["src/core.ts","src/caller.ts"],edges:[{from:"src/caller.ts",to:"src/core.ts",resolution:"precise"}]})};
  }});
  assert.equal(result.forFile("src/core.ts").head.affected[0].path,"src/caller.ts");
  assert.equal(result.summary.base.revision,index.ancestor);
  assert.equal(calls.filter(a=>a.includes("rm")).length,2);
  for(const root of roots)await assert.rejects(fs.stat(root),/ENOENT/);
});
test("unapproved and absent integrations never invoke Docker",async()=>{
  const execute=async()=>{throw Error("must not run");};
  assert.equal(await codegraphImpact(fixture(),{execute}),undefined);
  const denied=await codegraphImpact(fixture(),{approveCodegraph:async()=>false,execute});
  assert.equal(denied.summary.status,"declined");
});
test("rejects external graph paths and follows bounded reverse dependency edges",()=>{
  const g=normalizeGraph({nodes:["a","b","c","/etc/passwd"],edges:[{from:"b",to:"a"},{from:"c",to:"b"},{from:"/etc/passwd",to:"a"}]},new Set(["a","b","c"]));
  assert.deepEqual(impact({status:"available",...g},"a").affected.map(x=>x.path),["b","c"]);
  assert.equal(g.coverage.rejected,2);
  assert.throws(()=>containerArgs("tcp://remote:2375","harshwhinny-ab","/tmp/snapshot"),/Invalid/);
});
test("unavailable runner preserves native review fallback",async()=>{
  const r=await codegraphImpact(fixture(),{approveCodegraph:async()=>true,endpoint:"unix:///var/run/docker.sock",execute:async()=>{throw Error("image missing");}});
  assert.equal(r.summary.head.status,"unavailable");
  assert.equal(r.forFile("src/core.ts").base.status,"unavailable");
});
test("real Codegraph image resolves a TypeScript file dependency",{skip:process.env.HARSHWHINNY_CODEGRAPH_SMOKE!=="1"},async()=>{
  const index=fixture();
  index.read=async(name)=>({text:name==="src/core.ts"?"export function core(){return 1;}\n":"import {core} from './core';\nexport const value=core();\n"});
  // Only this synthetic fixture may expose container diagnostics to CI. Keep
  // production fallback messages free of arbitrary repository content.
  const exec=promisify(execFile);
  const diagnostics=[];
  const r=await codegraphImpact(index,{approveCodegraph:async()=>true,execute:async(cmd,args,opts)=>{
    try{
      const result=await exec(cmd,args,opts);
      if(args.includes("run")){
        try{JSON.parse(result.stdout);}catch(error){diagnostics.push(String(error),result.stdout,result.stderr);}
      }
      return result;
    }catch(error){
      if(args.includes("run"))diagnostics.push(String(error),error.stdout,error.stderr);
      throw error;
    }
  }});
  const detail=JSON.stringify({summary:r.summary,diagnostics});
  for(const version of ["head","base"]){
    assert.equal(r.summary[version].status,"available",detail);
    assert.ok(r.forFile("src/core.ts")[version].affected.some(x=>x.path==="src/caller.ts"),detail);
  }
});
