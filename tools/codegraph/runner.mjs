import fs from "node:fs/promises";
import path from "node:path";
import {collectGraph} from "@lzehrung/codegraph-core/graphs";

const root="/snapshot";
const files=[];
async function walk(dir){
  for(const entry of await fs.readdir(dir,{withFileTypes:true})){
    const file=path.join(dir,entry.name);
    if(entry.isDirectory())await walk(file);
    else if(entry.isFile())files.push(file);
  }
}
await walk(root);
files.sort();
if(files.length>3000)throw Error("Snapshot exceeds file budget");
const relative=value=>{
  if(typeof value!=="string")return null;
  const p=path.relative(root,path.resolve(root,value));
  return p&&!p.startsWith("../")&&p!==".."&&!path.isAbsolute(p)?p:null;
};
// Only file dependency edges are needed; avoid constructing the full symbol index.
const graph=await collectGraph(root,files,{threads:1,resolveNodeModules:false});
const allowed=new Set(files.map(relative));
const nodes=[...graph.nodes].map(relative).filter(x=>allowed.has(x));
const edges=[];
let truncated=false;
for(const edge of graph.edges){
  if(edge.to?.type!=="file")continue;
  const from=relative(edge.from),to=relative(edge.to.path);
  if(!allowed.has(from)||!allowed.has(to)||from===to)continue;
  if(edges.length>=20000){truncated=true;break;}
  edges.push({from,to,resolution:edge.resolved});
}
process.stdout.write(JSON.stringify({nodes:[...new Set(nodes)],edges,truncated}));
