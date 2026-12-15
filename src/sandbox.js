"use strict";
const {execFile}=require("node:child_process");
const {promisify}=require("node:util");
const {randomUUID}=require("node:crypto");
const fs=require("node:fs/promises");
const os=require("node:os");
const path=require("node:path");
const exec=promisify(execFile);
const images=Object.freeze({test:"node:22-bookworm",playwright:"mcr.microsoft.com/playwright:v1.56.1-noble"});
const SCRIPT=[
  "cd /work",
  "tar -xf /snapshot.tar || exit 125",
  "if [ ! -f package.json ]; then echo 'No package.json in snapshot'; exit 125; fi",
  "if [ -d /opt/harshwhinny/npm-cache ]; then mkdir -p /tmp/npm-cache; cp -a /opt/harshwhinny/npm-cache/. /tmp/npm-cache/; fi",
  "if [ -f package-lock.json ]; then npm ci --offline --ignore-scripts --no-audit --no-fund || exit 125; fi",
  "case \"$1\" in",
  "test) npm test ;;",
  "playwright) if [ ! -f node_modules/@playwright/test/cli.js ]; then echo 'Offline Playwright dependencies unavailable'; exit 125; fi; node node_modules/@playwright/test/cli.js test ;;",
  "*) exit 125 ;;",
  "esac"
].join("\n");
function cliEnvironment(){
  return Object.fromEntries(["PATH","HOME","USERPROFILE","SYSTEMROOT"].filter(key=>process.env[key]!==undefined).map(key=>[key,process.env[key]]));
}
function unavailable(message,output=""){
  return Object.assign(Error(message),{code:"SANDBOX_UNAVAILABLE",stdout:output});
}
function containerArgs({endpoint,name,archive,check,image=images[check]}){
  if(!Object.hasOwn(images,check)||!/^unix:\/\/\/[^\r\n]+$/.test(endpoint)||
    !/^harshwhinny-[a-f0-9-]+$/.test(name)||!path.isAbsolute(archive)||/[,\r\n]/.test(archive)||
    typeof image!=="string"||!/^[A-Za-z0-9][A-Za-z0-9./:_@-]{0,250}$/.test(image))
    throw Error("Invalid isolated check arguments");
  return ["--host",endpoint,"run","--rm","--name",name,"--pull","never",
    "--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges=true",
    "--pids-limit","256","--memory","2g","--cpus","2","--init","--user","1000:1000",
    "--tmpfs","/work:rw,exec,nosuid,nodev,size=1g,mode=1777",
    "--tmpfs","/tmp:rw,exec,nosuid,nodev,size=512m,mode=1777","--shm-size","256m",
    "--env","HOME=/tmp","--env","CI=1","--env","npm_config_cache=/tmp/npm-cache",
    "--env","npm_config_offline=true","--env","npm_config_audit=false",
    "--mount","type=bind,source="+archive+",target=/snapshot.tar,readonly",
    "--entrypoint","/bin/sh",image,"-eu","-c",SCRIPT,"harshwhinny",check];
}
async function localEndpoint(){
  for(const socket of [path.join(os.homedir(),".docker","run","docker.sock"),"/var/run/docker.sock"]){
    try{if((await fs.stat(socket)).isSocket())return "unix://"+socket;}catch{}
  }
  throw unavailable("A local Docker daemon is required; no unsandboxed fallback.");
}
async function runIsolatedCheck({root,head,check,signal,image,execute=exec,endpoint}){
  if(!Object.hasOwn(images,check)||!/^[a-f0-9]{40,64}$/i.test(head))throw Error("Invalid check snapshot");
  signal?.throwIfAborted();
  const host=endpoint||await localEndpoint();
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-sandbox-"));
  const archive=path.join(await fs.realpath(dir),"snapshot.tar");
  const name="harshwhinny-"+randomUUID();
  const opts={timeout:30000,maxBuffer:2*1024*1024,signal,shell:false,env:cliEnvironment()};
  let launched=false;
  try{
    // Export only the immutable commit; no .git, untracked files, ignored
    // files, host dependencies, credentials, or active checkout mount.
    await execute("git",["archive","--format=tar","--output="+archive,head],{...opts,cwd:root});
    await fs.chmod(archive,0o444);
    signal?.throwIfAborted();
    launched=true;
    try{return await execute("docker",containerArgs({endpoint:host,name,archive,check,image}),{...opts,timeout:300000});}
    catch(error){
      if(signal?.aborted)throw signal.reason||error;
      if(!Number.isInteger(error.code)||[125,126,127].includes(error.code))
        throw unavailable("Isolated check could not start or complete.",[error.stdout,error.stderr].filter(Boolean).join("\n"));
      throw error;
    }
  }finally{
    if(launched){
      try{await execute("docker",["--host",host,"rm","-f",name],{...opts,signal:undefined,timeout:15000});}catch{}
    }
    await fs.rm(dir,{recursive:true,force:true});
  }
}
module.exports={runIsolatedCheck,containerArgs,images};
