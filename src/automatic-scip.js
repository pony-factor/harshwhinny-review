"use strict";
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFile}=require("node:child_process"),{promisify}=require("node:util"),{randomUUID}=require("node:crypto");
const {localEndpoint,cliEnvironment}=require("./sandbox");
const {materialize}=require("./codegraph-core");
const {loadScip}=require("./scip");
const {decodeScip,MAX_BYTES}=require("./scip-binary");
const exec=promisify(execFile),IMAGE="harshwhinny-scip-typescript:0.6.2";
const SOURCE=/\.(?:[cm]?[jt]s|[jt]sx|svelte)$/i;
function containerArgs(endpoint,image,name,snapshot){
  if(!/^unix:\/\/\/[^\r\n]+$/.test(endpoint)||!/^sha256:[a-f0-9]{64}$/.test(image)||!/^harshwhinny-[a-f0-9-]+$/.test(name)||!path.isAbsolute(snapshot)||/[,\r\n]/.test(snapshot))throw Error("Invalid SCIP sandbox arguments");
  return ["--host",endpoint,"run","--rm","--name",name,"--pull","never","--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges=true","--pids-limit","128","--memory","2g","--cpus","2","--init","--user","1000:1000",
    "--tmpfs","/work:rw,nosuid,nodev,noexec,size=256m,mode=1777","--tmpfs","/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777","--env","HOME=/tmp","--env","NODE_OPTIONS=--max-old-space-size=1400","--mount","type=bind,source="+snapshot+",target=/snapshot,readonly","--workdir","/work","--entrypoint","node",image,"/opt/scip/runner.cjs"];
}
async function generateVersion(index,version,{endpoint,image,execute,signal}){
  const revision=version==="head"?index.head:index.ancestor;
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-scip-")),name="harshwhinny-"+randomUUID();
  const opts={signal,shell:false,encoding:"buffer",env:cliEnvironment(),timeout:180000,maxBuffer:MAX_BYTES};
  let launched=false,coverage;
  try{
    const snapshot=path.join(await fs.realpath(dir),"snapshot");
    await fs.mkdir(snapshot,{mode:0o755});
    const staged=await materialize(index,version,snapshot,signal);
    coverage=staged.coverage;
    signal?.throwIfAborted();await index.assertCurrent();
    if(![...staged.names].some(p=>SOURCE.test(p)))return {status:"unavailable",revision,coverage,reason:"No supported readable source files"};
    launched=true;
    const {stdout}=await execute("docker",containerArgs(endpoint,image,name,snapshot),opts);
    signal?.throwIfAborted();await index.assertCurrent();
    const decoded=decodeScip(stdout);
    // Do not trust paths or embedded source even from an indexer. The decoder
    // discards source text and the importer independently checks the manifest.
    const documents=decoded.documents.filter(d=>staged.names.has(d.relativePath)&&SOURCE.test(d.relativePath));
    if(!documents.length)return {status:"unavailable",revision,coverage,reason:"No supported indexed documents"};
    const data={documents};
    if(Buffer.byteLength(JSON.stringify(data))>MAX_BYTES)throw Error("Decoded SCIP exceeds budget");
    return {status:"available",revision,coverage,entry:{revision,index:data}};
  }catch(error){
    signal?.throwIfAborted();await index.assertCurrent();
    return {status:"unavailable",revision,coverage,reason:"Local SCIP generation or decoding failed"};
  }finally{
    if(launched)try{await execute("docker",["--host",endpoint,"rm","-f",name],{...opts,signal:undefined,timeout:15000});}catch{}
    await fs.rm(dir,{recursive:true,force:true});
  }
}
async function automaticScip(index,{enabled=true,signal,execute=exec,endpoint}={}){
  if(enabled===false)return undefined;
  if(enabled!==true)throw Error("Invalid automatic SCIP setting");
  signal?.throwIfAborted();
  const absent=reason=>({summary:{provider:"SCIP",generation:{status:"unavailable",reason}},forFile:()=>undefined});
  if(![...index.manifest,...index.baseManifest].some(x=>x.readable&&SOURCE.test(x.name)))return absent("No supported source files");
  let host,image;
  try{
    host=endpoint||await localEndpoint();
    if(!/^unix:\/\/\/[^\r\n]+$/.test(host))return absent("Local Docker required");
    const r=await execute("docker",["--host",host,"image","inspect","--format","{{.Id}}",IMAGE],{signal,timeout:10000,maxBuffer:4096,shell:false,env:cliEnvironment()});
    image=r.stdout.trim();
    if(!/^sha256:[a-f0-9]{64}$/.test(image))return absent("Invalid local image");
  }catch(error){signal?.throwIfAborted();return absent("Local SCIP image or Docker unavailable");}
  const head=await generateVersion(index,"head",{endpoint:host,image,execute,signal});
  const base=await generateVersion(index,"base",{endpoint:host,image,execute,signal});
  const result=loadScip(index,{head:head.entry,base:base.entry});
  const describe=({entry,...rest})=>rest;
  return {...result,summary:{...result.summary,generation:{status:head.entry&&base.entry?"available":head.entry||base.entry?"partial":"unavailable",head:describe(head),base:describe(base)}}};
}
module.exports={automaticScip,containerArgs,IMAGE};
