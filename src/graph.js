"use strict";
const fs=require("node:fs/promises");
const path=require("node:path");
const {createHash,randomUUID}=require("node:crypto");
const {imports}=require("./discovery");
const MAX_FILES=10000,MAX_CACHE_BYTES=64*1024*1024,MAX_RECORDS=500;
const SCHEMA=1;
function language(name){
  if(/\.[cm]?jsx?$/i.test(name))return "javascript";
  if(/\.[cm]?ts$/i.test(name))return "typescript";
  if(/\.tsx$/i.test(name))return "tsx";
  if(/\.py$/i.test(name))return "python";
}
function parserFor(lang){
  const Parser=require("tree-sitter");
  const grammar=lang==="javascript"?require("tree-sitter-javascript"):
    lang==="python"?require("tree-sitter-python"):require("tree-sitter-typescript")[lang];
  const parser=new Parser();parser.setLanguage(grammar);return parser;
}
function parseSource(name,source){
  const lang=language(name);
  if(!lang)return undefined;
  const tree=parserFor(lang).parse(source);
  const symbols=[],calls=[],references=[];
  const stack=[tree.rootNode];
  let truncated=false;
  while(stack.length){
    const node=stack.pop();
    if(/^(?:function_declaration|function_definition|class_declaration|class_definition|interface_declaration|type_alias_declaration|method_definition|variable_declarator)$/.test(node.type)){
      const n=node.childForFieldName("name");
      if(n&&/^[\w$]+$/.test(n.text))symbols.push({name:n.text,kind:node.type,line:n.startPosition.row+1});
    }
    if(/^(?:call_expression|call)$/.test(node.type)){
      const n=node.childForFieldName("function");
      const name=n?.text.match(/[\w$]+$/)?.[0];
      if(name)calls.push({name,line:node.startPosition.row+1});
    }
    if(/^(?:identifier|type_identifier)$/.test(node.type)&&node.text.length<=120)
      references.push({name:node.text,line:node.startPosition.row+1});
    if(symbols.length+calls.length+references.length>=MAX_RECORDS){truncated=true;break;}
    for(let i=node.namedChildCount-1;i>=0;i--)stack.push(node.namedChild(i));
  }
  return {symbols,calls,references,imports:imports(source),parseErrors:tree.rootNode.hasError,truncated};
}
function hash(value){return createHash("sha256").update(value).digest("hex");}
async function saveAtomic(filename,value){
  const encoded=JSON.stringify(value);
  if(Buffer.byteLength(encoded)>MAX_CACHE_BYTES)throw Error("Graph cache exceeds storage budget");
  await fs.mkdir(path.dirname(filename),{recursive:true,mode:0o700});
  const temp=filename+"."+randomUUID()+".tmp";
  try{await fs.writeFile(temp,encoded,{mode:0o600,flag:"wx"});await fs.rename(temp,filename);}
  finally{await fs.rm(temp,{force:true});}
}
function cosine(a,b){
  if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length||!a.length)return 0;
  let dot=0,x=0,y=0;
  for(let i=0;i<a.length;i++){dot+=a[i]*b[i];x+=a[i]**2;y+=b[i]**2;}
  return x&&y?dot/Math.sqrt(x*y):0;
}
function validVector(value){return Array.isArray(value)&&value.length>0&&value.length<=4096&&value.every(Number.isFinite);}
function stem(name){return path.posix.basename(name).replace(/\.[^.]+$/,"");}
function edgesFor(files){
  const defs=new Map(),byStem=new Map(),byPath=new Set(files.map(x=>x.path));
  for(const file of files){
    for(const s of file.symbols){if(!defs.has(s.name))defs.set(s.name,new Set());defs.get(s.name).add(file.path);}
    const key=stem(file.path);if(!byStem.has(key))byStem.set(key,[]);byStem.get(key).push(file.path);
  }
  const edges=[];
  for(const file of files){
    const seen=new Set();
    const add=(target,kind,symbol)=>{const key=JSON.stringify([target,kind,symbol]);if(target!==file.path&&!seen.has(key)&&seen.size<200){seen.add(key);edges.push({from:file.path,to:target,kind,symbol});}};
    for(const spec of file.imports){
      if(spec.startsWith(".")){
        const raw=path.posix.normalize(path.posix.join(path.posix.dirname(file.path),spec));
        const candidates=[raw,...[".js",".ts",".tsx",".jsx",".py","/index.js","/index.ts"].map(x=>raw+x)].filter(x=>byPath.has(x));
        for(const target of candidates)add(target,"import",spec);
      }else{
        const candidates=byStem.get(stem(spec))||[];
        if(candidates.length===1)add(candidates[0],"candidate import",spec);
      }
    }
    for(const call of file.calls){const targets=defs.get(call.name);if(targets?.size===1)add([...targets][0],"candidate call",call.name);}
    for(const ref of file.references){const targets=defs.get(ref.name);if(targets?.size===1)add([...targets][0],"candidate reference",ref.name);}
  }
  return edges;
}
async function buildGraph(index,{storageDirectory,embed,embeddingModel,parse=parseSource,signal}={}){
  if(typeof storageDirectory!=="string"||!path.isAbsolute(storageDirectory))throw Error("Explicit external graph storage directory required");
  await fs.mkdir(storageDirectory,{recursive:true,mode:0o700});
  const storage=await fs.realpath(storageDirectory);
  if(storage===index.root||storage.startsWith(index.root+path.sep))throw Error("Graph storage must be outside the reviewed checkout");
  const filename=path.join(storage,hash(index.root)+".json");
  let prior;
  try{
    const stat=await fs.lstat(filename);
    if(!stat.isFile()||stat.size>MAX_CACHE_BYTES)throw Error("Invalid graph cache");
    prior=JSON.parse(await fs.readFile(filename,"utf8"));
  }catch(error){if(error.code!=="ENOENT")throw error;}
  if(prior&&(prior.schema!==SCHEMA||prior.root!==index.root||!Array.isArray(prior.files)))prior=undefined;
  if(embed&&(typeof embeddingModel!=="string"||!embeddingModel.trim()))throw Error("Embedding identity required");
  const cached=new Map((prior?.files||[]).map(f=>[f.path,f]));
  const files=[],omitted=[];
  let reused=0,parsed=0,embedded=0;
  const candidates=index.manifest.filter(x=>x.readable&&language(x.name));
  for(const item of candidates.slice(0,MAX_FILES)){
    signal?.throwIfAborted();
    let record=cached.get(item.name);
    if(record?.sha===item.sha&&Array.isArray(record.symbols)&&Array.isArray(record.calls)&&Array.isArray(record.references)&&Array.isArray(record.imports)){
      record={...record};reused++;
    }else{
      const source=await index.read(item.name);
      if(source.text===undefined){omitted.push(item.name);continue;}
      const data=parse(item.name,source.text);
      if(!data){omitted.push(item.name);continue;}
      record={path:item.name,sha:item.sha,...data};parsed++;
    }
    if(embed&&(!validVector(record.vector)||record.embeddingModel!==embeddingModel)){
      const source=await index.read(item.name);
      const vector=await embed(source.text.slice(0,8000),{signal});
      if(!validVector(vector))throw Error("Invalid embedding vector");
      record.vector=vector;record.embeddingModel=embeddingModel;embedded++;
    }
    if(!embed){delete record.vector;delete record.embeddingModel;}
    files.push(record);
  }
  await index.assertCurrent();
  const edges=edgesFor(files);
  const data={schema:SCHEMA,root:index.root,head:index.head,files,edges,omitted,
    coverage:{candidates:candidates.length,indexed:files.length,reused,parsed,embedded,truncated:candidates.length>MAX_FILES||omitted.length>0||files.some(x=>x.truncated||x.parseErrors)}};
  await saveAtomic(filename,data);
  return data;
}
function lookup(graph,name){
  if(typeof name!=="string"||!name||name.length>120)throw Error("Invalid symbol");
  return graph.files.flatMap(file=>file.symbols.filter(s=>s.name===name).map(s=>({path:file.path,...s}))).slice(0,100);
}
async function searchGraph(graph,query,{embed,signal}={}){
  if(typeof query!=="string"||!query.trim()||query.length>1000)throw Error("Invalid graph query");
  const exact=lookup(graph,query.length<=120?query:query.slice(0,120));
  const tokens=query.toLowerCase().match(/[\w$]+/g)||[];
  const vector=embed?await embed(query,{signal}):null;
  if(vector&&!validVector(vector))throw Error("Invalid query embedding");
  const ranked=graph.files.map(file=>{
    const hay=[file.path,...file.symbols.map(x=>x.name),...file.imports].join(" ").toLowerCase();
    const lexical=tokens.filter(x=>hay.includes(x)).length/Math.max(tokens.length,1);
    const semantic=vector?Math.max(0,cosine(vector,file.vector)):0;
    return {path:file.path,score:lexical+semantic,semantic};
  }).filter(x=>x.score>0).sort((a,b)=>b.score-a.score).slice(0,20);
  return {exact,ranked,semanticEnabled:!!vector,coverage:graph.coverage};
}
function impact(graph,changed,{depth=2,limit=60}={}){
  const visited=new Set(changed),queue=changed.map(path=>({path,depth:0})),affected=[];
  while(queue.length&&affected.length<limit){
    const next=queue.shift();if(next.depth>=depth)continue;
    for(const edge of graph.edges){
      if(edge.to!==next.path||visited.has(edge.from))continue;
      visited.add(edge.from);affected.push({path:edge.from,via:edge.to,kind:edge.kind,symbol:edge.symbol,depth:next.depth+1});
      queue.push({path:edge.from,depth:next.depth+1});if(affected.length>=limit)break;
    }
  }
  return {changed,affected,coverage:graph.coverage,caveat:"Candidate dependency edges; not a compiler-resolved graph."};
}
module.exports={buildGraph,parseSource,lookup,searchGraph,impact,edgesFor};
