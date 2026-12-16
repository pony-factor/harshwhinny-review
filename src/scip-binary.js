"use strict";
// Bounded reader for the review-relevant subset of SCIP protobuf.
// Field numbers: scip-code/scip scip.proto, c3a4ab4db743a9bbd5a056edb79b5a0aa2394246.
// Unknown fields are skipped; source text, documentation and diagnostics are never decoded.
const {TextDecoder}=require("node:util");
const MAX_BYTES=32*1024*1024,MAX_DOCS=10000,MAX_RECORDS=200000,MAX_FIELDS=4000000;
const utf8=new TextDecoder("utf-8",{fatal:true});
function decodeScip(input){
  if(!(input instanceof Uint8Array)||input.byteLength>MAX_BYTES||!input.byteLength)throw Error("Invalid SCIP binary size");
  let fields=0,records=0;
  const documents=[];
  function count(){if(++records>MAX_RECORDS)throw Error("SCIP record budget exceeded");}
  function reader(data){
    let p=0;
    function varint(){
      let n=0n;
      for(let i=0;i<10;i++){
        if(p>=data.length)throw Error("Truncated SCIP varint");
        const b=data[p++];
        if(i===9&&b>1)throw Error("Invalid SCIP varint");
        n|=BigInt(b&127)<<BigInt(7*i);
        if(!(b&128))return n;
      }
      throw Error("Invalid SCIP varint");
    }
    function uint(){
      const n=varint();if(n>BigInt(Number.MAX_SAFE_INTEGER))throw Error("Invalid SCIP integer");return Number(n);
    }
    function bytes(){
      const n=uint();if(n>data.length-p)throw Error("Truncated SCIP field");
      const v=data.subarray(p,p+n);p+=n;return v;
    }
    function skip(w){
      if(w===0){varint();return;}
      if(w===2){bytes();return;}
      if(w===1||w===5){p+=w===1?8:4;if(p>data.length)throw Error("Truncated SCIP fixed field");return;}
      throw Error("Unsupported SCIP wire type");
    }
    function walk(fn){
      while(p<data.length){
        if(++fields>MAX_FIELDS)throw Error("SCIP field budget exceeded");
        const tag=uint(),id=Math.floor(tag/8),w=tag%8;
        if(!id||id>536870911)throw Error("Invalid SCIP field tag");
        if(!fn(id,w))skip(w);
      }
    }
    function number(w){
      if(w!==0)throw Error("Invalid SCIP integer wire");
      const n=uint();if(n>2147483647)throw Error("Invalid SCIP position or role");return n;
    }
    function string(w,limit){
      if(w!==2)throw Error("Invalid SCIP string wire");
      const b=bytes();if(b.length>limit)throw Error("Oversized SCIP string");return utf8.decode(b);
    }
    function message(w,fn){
      if(w!==2)throw Error("Invalid SCIP message wire");return fn(reader(bytes()));
    }
    function packed(w,out){
      if(w===0){out.push(number(w));}
      else if(w===2){const r=reader(bytes());while(!r.done()){out.push(r.number(0));if(out.length>4)throw Error("Oversized SCIP range");}}
      else throw Error("Invalid SCIP range wire");
      if(out.length>4)throw Error("Oversized SCIP range");
    }
    return {walk,number,string,message,packed,done:()=>p===data.length};
  }
  function typed(r,multi){
    const keys=multi?["startLine","startCharacter","endLine","endCharacter"]:["line","startCharacter","endCharacter"];
    const o={};r.walk((id,w)=>{if(id>keys.length)return false;o[keys[id-1]]=r.number(w);return true;});return o;
  }
  function occurrence(r){
    count();const o={range:[],enclosingRange:[]};
    r.walk((id,w)=>{
      if(id===1)r.packed(w,o.range);
      else if(id===2)o.symbol=r.string(w,4096);
      else if(id===3)o.symbolRoles=r.number(w);
      else if(id===7)r.packed(w,o.enclosingRange);
      else if(id===8||id===9){delete o.singleLineRange;delete o.multiLineRange;o[id===8?"singleLineRange":"multiLineRange"]=r.message(w,x=>typed(x,id===9));}
      else if(id===10||id===11){delete o.singleLineEnclosingRange;delete o.multiLineEnclosingRange;o[id===10?"singleLineEnclosingRange":"multiLineEnclosingRange"]=r.message(w,x=>typed(x,id===11));}
      else return false;return true;
    });return o;
  }
  function relationship(r){
    count();const o={};r.walk((id,w)=>{if(id===1)o.symbol=r.string(w,4096);else if(id===3)o.isImplementation=r.number(w)!==0;else return false;return true;});return o;
  }
  function symbol(r){
    count();const o={relationships:[]};r.walk((id,w)=>{if(id===1)o.symbol=r.string(w,4096);else if(id===4)o.relationships.push(r.message(w,relationship));else return false;return true;});return o;
  }
  function document(r){
    const o={occurrences:[],symbols:[]};r.walk((id,w)=>{if(id===1)o.relativePath=r.string(w,2048);else if(id===2)o.occurrences.push(r.message(w,occurrence));else if(id===3)o.symbols.push(r.message(w,symbol));else return false;return true;});return o;
  }
  const root=reader(input);
  root.walk((id,w)=>{if(id!==2)return false;if(documents.length>=MAX_DOCS)throw Error("SCIP document budget exceeded");documents.push(root.message(w,document));return true;});
  return {documents};
}
module.exports={decodeScip,MAX_BYTES};
