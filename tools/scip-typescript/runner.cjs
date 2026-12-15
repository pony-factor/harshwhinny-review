"use strict";
// Only a synthetic config is used. No package installation, workspace
// commands, repository plugins, generated code, or build scripts.
const fs=require("node:fs"),path=require("node:path");
const {spawnSync}=require("node:child_process");
const root="/snapshot",config="/work/tsconfig.json",output="/work/index.scip";
const files=[];
function walk(dir){
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
    const p=path.join(dir,e.name);
    if(e.isDirectory()&&!["node_modules",".git",".svn"].includes(e.name))walk(p);
    else if(e.isFile()&&/\.(?:[cm]?[jt]s|[jt]sx|svelte)$/i.test(e.name))files.push(p);
  }
}
walk(root);files.sort();
if(!files.length||files.length>3000)throw Error("Invalid SCIP source count");
fs.writeFileSync(config,JSON.stringify({compilerOptions:{allowJs:true,checkJs:false,noEmit:true,skipLibCheck:true,jsx:"preserve",target:"ESNext",module:"ESNext",moduleResolution:"Bundler",types:[]},files}),{flag:"wx"});
const r=spawnSync("scip-typescript",["index","--cwd",root,"--output",output,"--no-global-caches","--no-progress-bar",config],{cwd:"/work",stdio:["ignore",2,2],timeout:165000,shell:false});
if(r.error||r.status!==0)throw Error("SCIP indexer failed");
const st=fs.statSync(output);
if(!st.isFile()||st.size<1||st.size>32*1024*1024)throw Error("Invalid SCIP output");
process.stdout.write(fs.readFileSync(output));
