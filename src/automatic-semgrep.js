"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFile}=require("node:child_process"),{promisify}=require("node:util"),{randomUUID}=require("node:crypto");
const {localEndpoint,cliEnvironment}=require("./sandbox"),{loadSemgrep}=require("./semgrep");
const exec=promisify(execFile),IMAGE="harshwhinny-semgrep:1.189.0";
const MAX_FILES=512,MAX_BYTES=32*1024*1024,MAX_OUTPUT=8*1024*1024;
function safe(p){
  return typeof p==="string"&&p.length>0&&p.length<=512&&!/[\x00-\x1f\x7f\\,]/.test(p)&&
    p.split("/").every(x=>x&&x!=="."&&x!==".."&&![".git",".svn","node_modules",".semgrepignore",".gitignore",".semgrep.yml",".semgrep.yaml"].includes(x.toLowerCase()));
}
function candidates(index,version){
  const changed=new Set(index.names);
  return (version==="head"?index.manifest:index.baseManifest).filter(x=>x.readable&&changed.has(x.name)).map(x=>x.name).sort();
}
async function stage(index,version,root,signal){
  const files=candidates(index,version),names=new Set();let bytes=0,skipped=0;
  for(const name of files){
    signal?.throwIfAborted();
    if(!safe(name)||names.size>=MAX_FILES){skipped++;continue;}
    const source=await index.read(name,version);
    if(source.omitted||typeof source.text!=="string"){skipped++;continue;}
    const size=Buffer.byteLength(source.text);
    if(bytes+size>MAX_BYTES){skipped++;continue;}
    const target=path.join(root,...name.split("/"));
    await fs.mkdir(path.dirname(target),{recursive:true,mode:0o755});
    await fs.writeFile(target,source.text,{flag:"wx",mode:0o444});
    names.add(name);bytes+=size;
  }
  return {names,coverage:{eligible:files.length,exported:names.size,skipped,bytes}};
}
function args(endpoint,image,name,snapshot){
  if(!/^unix:\/\/\/[^\r\n]+$/.test(endpoint)||!/^sha256:[a-f0-9]{64}$/.test(image)||
    !/^harshwhinny-[a-f0-9-]+$/.test(name)||!path.isAbsolute(snapshot)||/[,\r\n]/.test(snapshot))
    throw Error("Invalid Semgrep sandbox arguments");
  return ["--host",endpoint,"run","--rm","--name",name,"--pull","never","--network","none","--read-only",
    "--cap-drop","ALL","--security-opt","no-new-privileges=true","--pids-limit","128","--memory","2g","--cpus","2","--init","--user","1000:1000",
    "--tmpfs","/tmp:rw,nosuid,nodev,size=256m,mode=1777","--env","HOME=/tmp","--env","SEMGREP_SEND_METRICS=off",
    "--env","SEMGREP_ENABLE_VERSION_CHECK=0","--mount","type=bind,source="+snapshot+",target=/snapshot,readonly",
    "--workdir","/snapshot","--entrypoint","semgrep",image,"scan","--oss-only","--config=/opt/semgrep/rules",
    "--metrics=off","--disable-version-check","--disable-nosem","--no-git-ignore","--novcs","--no-rewrite-rule-ids",
    "--jobs=2","--timeout=15","--max-target-bytes=2097152","--json","--quiet","."];
}
function normalize(stdout,names){
  if(typeof stdout!=="string"||Buffer.byteLength(stdout)>MAX_OUTPUT)throw Error("Invalid Semgrep output size");
  const raw=JSON.parse(stdout);
  if(!Array.isArray(raw?.results)||!Array.isArray(raw.errors)||!Array.isArray(raw.paths?.scanned)||
    raw.results.length>10000||raw.errors.length>10000||raw.paths.scanned.length>50000)throw Error("Invalid Semgrep report");
  const local=p=>{
    if(typeof p!=="string")return null;
    const q=p.startsWith("/snapshot/")?p.slice(10):p.startsWith("./")?p.slice(2):p;
    return names.has(q)?q:null;
  };
  const scanned=new Set(raw.paths.scanned.map(local).filter(Boolean)),results=[];
  let rejected=0;
  for(const hit of raw.results){
    const p=local(hit?.path);
    if(!p||!scanned.has(p)){rejected++;continue;}
    results.push({path:p,check_id:hit.check_id,start:{line:hit.start?.line,col:hit.start?.col},
      end:{line:hit.end?.line,col:hit.end?.col},extra:{severity:hit.extra?.severity,is_ignored:hit.extra?.is_ignored}});
  }
  // Preserve incomplete-scan signals without retaining snippets, raw errors or
  // arbitrary diagnostic text. The existing importer validates all candidates.
  const incomplete=rejected>0||scanned.size!==names.size||raw.errors.length>0||
    (Array.isArray(raw.paths.skipped)&&raw.paths.skipped.length>0);
  return {report:{results,errors:incomplete?[{}]:[],paths:{scanned:[...scanned]}},rejected,scanned:scanned.size,incomplete};
}
async function scanVersion(index,version,{endpoint,image,execute,signal}){
  const revision=version==="head"?index.head:index.ancestor;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-semgrep-")),name="harshwhinny-"+randomUUID();
  const opts={signal,shell:false,env:cliEnvironment(),timeout:180000,maxBuffer:MAX_OUTPUT};
  let launched=false,coverage;
  try{
    const snapshot=path.join(await fs.realpath(dir),"snapshot");await fs.mkdir(snapshot,{mode:0o755});
    const staged=await stage(index,version,snapshot,signal);coverage=staged.coverage;
    signal?.throwIfAborted();await index.assertCurrent();
    if(!staged.names.size)return {status:coverage.eligible?"unavailable":"not applicable",revision,coverage,reason:"No eligible source staged"};
    launched=true;
    const {stdout}=await execute("docker",args(endpoint,image,name,snapshot),opts);
    signal?.throwIfAborted();await index.assertCurrent();
    const normalized=normalize(stdout,staged.names);
    if(!normalized.scanned)return {status:"unavailable",revision,coverage,reason:"No staged files reported scanned"};
    if(coverage.skipped&&!normalized.report.errors.length)normalized.report.errors.push({});
    return {status:normalized.report.errors.length?"partial":"available",revision,coverage:{...coverage,scanned:normalized.scanned,rejected:normalized.rejected},
      entry:{revision,report:normalized.report}};
  }catch(error){
    signal?.throwIfAborted();await index.assertCurrent();
    return {status:"unavailable",revision,coverage,reason:"Local Semgrep execution or output validation failed"};
  }finally{
    if(launched)try{await execute("docker",["--host",endpoint,"rm","-f",name],{...opts,signal:undefined,timeout:15000});}catch{}
    await fs.rm(dir,{recursive:true,force:true});
  }
}
async function automaticSemgrep(index,{enabled=true,signal,execute=exec,endpoint}={}){
  if(enabled===false)return undefined;
  if(enabled!==true)throw Error("Invalid automatic Semgrep setting");
  signal?.throwIfAborted();
  const absent=(status,reason)=>({summary:{provider:"Semgrep",generation:{status,reason}},forFile:async()=>undefined});
  if(!candidates(index,"head").some(safe)&&!candidates(index,"base").some(safe))return absent("not applicable","No supported changed readable paths");
  let host,image;
  try{
    host=endpoint||await localEndpoint();
    if(!/^unix:\/\/\/[^\r\n]+$/.test(host))return absent("unavailable","Local Docker required");
    const r=await execute("docker",["--host",host,"image","inspect","--format","{{.Id}}",IMAGE],{signal,timeout:10000,maxBuffer:4096,shell:false,env:cliEnvironment()});
    image=r.stdout.trim();
    if(!/^sha256:[a-f0-9]{64}$/.test(image))return absent("unavailable","Invalid local scanner image");
  }catch(error){signal?.throwIfAborted();return absent("unavailable","Local Semgrep image or Docker unavailable");}
  const head=await scanVersion(index,"head",{endpoint:host,image,execute,signal});
  const base=await scanVersion(index,"base",{endpoint:host,image,execute,signal});
  const result=loadSemgrep(index,{head:head.entry,base:base.entry},signal);
  const describe=({entry,...rest})=>rest;
  const complete=[head,base].every(x=>["available","not applicable"].includes(x.status));
  const status=head.entry||base.entry?(complete?"available":"partial"):"unavailable";
  return {...result,summary:{...result.summary,generation:{status,head:describe(head),base:describe(base),caveat:"Local user-selected rules and bounded changed-file scope; absence of matches does not establish safety."}}};
}
module.exports={automaticSemgrep,args,normalize,safe,IMAGE};
