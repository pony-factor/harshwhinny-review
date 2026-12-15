"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const fs=require("node:fs/promises"),os=require("node:os"),path=require("node:path");
const {execFileSync}=require("node:child_process");
const {openCheckout,reviewCheckout,findingsFor}=require("../src");
const {changedLines}=require("../src/checkout");
const {publishReview}=require("../src/publish");
async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"harshwhinny-"));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  git("init");git("config","user.name","Test");git("config","user.email","test@example.org");
  await fs.writeFile(path.join(root,"caller.js"),"callValidator();\n");
  await fs.writeFile(path.join(root,"validator.js"),"old();\n");
  await fs.writeFile(path.join(root,".env"),"test-secret\n");
  git("add",".");git("commit","-m","base");const base=git("rev-parse","HEAD");
  await fs.writeFile(path.join(root,"validator.js"),"newCall();\n");
  git("add",".");git("commit","-m","change");
  return {root,base};
}
test("indexes current checkout and excludes protected paths",async t=>{
  const {root,base}=await fixture(t),index=await openCheckout(root,base);
  assert.deepEqual(index.names,["validator.js"]);
  assert.match((await index.read("caller.js")).text,/callValidator/);
  assert.equal((await index.read("validator.js","base")).text,"old();\n");
  assert.equal((await index.read("validator.js","head")).text,"newCall();\n");
  assert.deepEqual(index.list("").files.map(x=>x.name),["caller.js","validator.js"]);
  assert.equal(index.list("validator",0,"base").total,1);
  assert.ok((await index.read(".env")).omitted);
  assert.ok((await index.read("../outside")).omitted);
  assert.equal((await index.search("callValidator")).hits[0].name,"caller.js");
});
test("session requests related evidence and produces anchored suggestion",async t=>{
  const {root,base}=await fixture(t);let id;
  const review=await reviewCheckout({directory:root,baseRef:base,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Review complete"};
    if(input.round===0){id=input.sessionId;return {requests:[{path:"caller.js",startLine:1,endLine:1}]};}
    assert.equal(input.sessionId,id);assert.match(input.prompt,/callValidator/);
    return {findings:[{path:"validator.js",side:"RIGHT",line:1,body:"Check caller compatibility",suggestion:"old();"}],notes:"Checked caller"};
  }});
  assert.equal(review.complete,true);assert.equal(review.findings.length,1);
});
test("rejects dirty checkout and invented anchors",async t=>{
  const {root,base}=await fixture(t);
  await fs.writeFile(path.join(root,"validator.js"),"dirty");
  await assert.rejects(openCheckout(root,base),/uncommitted/);
  assert.throws(()=>findingsFor({findings:[{path:"a",line:99,side:"RIGHT",body:"fake"}],notes:""},{name:"a",lines:changedLines("@@ -1 +1 @@\n-old\n+new\n")}),/Invalid changed-line/);
});
test("publication uses exact revisions and nonblocking review",async()=>{
  const head="a".repeat(40),base="b".repeat(40);
  const review={complete:true,head,base,summary:"Summary",reviewed:1,total:1,omitted:[],findings:[{path:"a",side:"RIGHT",line:1,body:"Finding"}]};
  const calls=[];
  const request=async(route,opts)=>{calls.push([route,opts]);if(opts)return {id:1};if(route.includes("?"))return [];return {state:"open",head:{sha:head},base:{sha:base}};};
  assert.deepEqual(await publishReview({request,repository:"owner/repo",number:1,review}),{id:1});
  assert.equal(calls.at(-1)[1].body.event,"COMMENT");
  assert.match(calls.at(-1)[1].body.body,/No local checks supplied/);
  await assert.rejects(publishReview({request,repository:"owner/repo",number:1,review:{...review,complete:false}}),/complete/);
});

test("literal Git pathspecs cannot expand into unrelated diffs",async t=>{
  const {root,base}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  await fs.writeFile(path.join(root,"[v]*.js"),"literal();\n");
  git("add","--","[v]*.js");git("commit","-m","literal path");
  const index=await openCheckout(root,base);
  const change=await index.patch("[v]*.js");
  assert.match(change.patch,/literal\(\)/);
  assert.doesNotMatch(change.patch,/newCall/);
});

test("one GPT session reviews all changed files sequentially and synthesizes local checks",async t=>{
  const {root,base}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  await fs.writeFile(path.join(root,"caller.js"),"newCall();\n");
  git("add","caller.js");git("commit","-m","caller change");
  const head=git("rev-parse","HEAD"),calls=[];
  const review=await reviewCheckout({directory:root,baseRef:base,
    checks:[{head,label:"npm test",status:"failed",exitCode:1,output:"assertion failed"}],
    runSession:async input=>{
      calls.push(input);
      if(input.kind==="summary"){
        assert.match(input.prompt,/assertion failed/);return {summary:"Tests failed"};
      }
      return {findings:[],notes:"Reviewed"};
    }});
  assert.equal(review.complete,true);assert.equal(review.reviewed,2);
  assert.equal(new Set(calls.map(x=>x.sessionId)).size,1);
  assert.deepEqual(calls.map(x=>x.round),[0,1,2]);
  assert.equal(review.checkEvidence[0].status,"failed");
});

test("GPT may inspect recorded test logs but cannot issue shell requests",async t=>{
  const {root,base}=await fixture(t);
  const head=execFileSync("git",["rev-parse","HEAD"],{cwd:root}).toString().trim();
  const checks=[{head,label:"npm test",status:"failed",exitCode:2,output:"specific assertion failure"}];
  const review=await reviewCheckout({directory:root,baseRef:base,checks,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Failed test"};
    if(input.round===0)return {requests:[{checkIndex:0}]};
    assert.match(input.prompt,/specific assertion failure/);
    return {findings:[],notes:"Checked the recorded failure"};
  }});
  assert.equal(review.complete,true);
  const blocked=await reviewCheckout({directory:root,baseRef:base,checks,runSession:async input=>
    input.kind==="summary"?{summary:"Incomplete"}:{requests:[{command:"npm test"}]}});
  assert.equal(blocked.complete,false);
});

test("review receives complete old and new changed files including unchanged distant code",async t=>{
  const {root,base}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  const context="const distantInvariant = true;\n"+Array.from({length:25},(_,i)=>"// unrelated line "+i).join("\n")+"\n";
  await fs.writeFile(path.join(root,"validator.js"),context+"old();\n");
  git("add",".");git("commit","-m","context");const ancestor=git("rev-parse","HEAD");
  await fs.writeFile(path.join(root,"validator.js"),context+"newCall();\n");
  git("add",".");git("commit","-m","modify");
  const review=await reviewCheckout({directory:root,baseRef:ancestor,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Reviewed"};
    const data=JSON.parse(input.prompt.slice(input.prompt.indexOf("\n")+1));
    // Git may include a distant declaration in a hunk heading, not its body.
    assert.doesNotMatch(data.patch.split("\n").filter(line=>!line.startsWith("@@")).join("\n"),/distantInvariant/);
    assert.equal(data.fileContext.mode,"full");
    assert.equal(data.fileContext.snapshots[0].text,context+"old();\n");
    assert.equal(data.fileContext.snapshots[1].text,context+"newCall();\n");
    return {findings:[],notes:"Compared complete source"};
  }});
  assert.equal(review.complete,true,JSON.stringify(review.omitted));
  assert.equal(review.notes[0].sourceCoverage.mode,"full");
});
test("large changed file is inspected in bounded lossless chunks before review",async t=>{
  const {root}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  const content=Array.from({length:1000},(_,i)=>"// "+i+" "+("long source context ".repeat(3))).join("\n")+"\n";
  await fs.writeFile(path.join(root,"validator.js"),content+"old();\n");git("add",".");git("commit","-m","large");
  const base=git("rev-parse","HEAD");
  await fs.writeFile(path.join(root,"validator.js"),content+"newCall();\n");git("add",".");git("commit","-m","change");
  const chunks={base:[],head:[]};
  const review=await reviewCheckout({directory:root,baseRef:base,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Reviewed"};
    const data=JSON.parse(input.prompt.slice(input.prompt.indexOf("\n")+1));
    if(input.kind==="understand"){
      chunks[data.version].push(data.text);
      return {understanding:"Source context inspected"};
    }
    assert.equal(chunks.base.join(""),content+"old();\n");
    assert.equal(chunks.head.join(""),content+"newCall();\n");
    assert.equal(data.fileContext.mode,"chunked");
    assert.equal(data.fileContext.inspectedChunks,data.fileContext.totalChunks);
    return {findings:[],notes:"Compared full source"};
  }});
  assert.equal(review.complete,true);
  assert.equal(review.notes[0].sourceCoverage.mode,"chunked");
});
test("added and deleted files identify absent versions without pretending source is missing",async t=>{
  const {root}=await fixture(t);
  const git=(...args)=>execFileSync("git",args,{cwd:root,stdio:["ignore","pipe","pipe"]}).toString().trim();
  const base=git("rev-parse","HEAD");
  await fs.rm(path.join(root,"caller.js"));
  await fs.writeFile(path.join(root,"new.js"),"newCall();\n");
  git("add","-A");git("commit","-m","add and delete");
  const seen=[];
  const review=await reviewCheckout({directory:root,baseRef:base,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Reviewed"};
    const data=JSON.parse(input.prompt.slice(input.prompt.indexOf("\n")+1));
    seen.push(data.fileContext.changeKind);
    assert.equal(data.fileContext.snapshots.filter(x=>x.absent).length,1);
    return {findings:[],notes:"Compared"};
  }});
  assert.equal(review.complete,true);assert.deepEqual(seen.sort(),["added","deleted"]);
});

test("optional council retains independent findings and keeps their prompts separate",async t=>{
  const {root,base}=await fixture(t);
  const primaryFinding={path:"validator.js",side:"RIGHT",line:1,body:"Primary-only defect"};
  const secondFinding={path:"validator.js",side:"RIGHT",line:1,body:"Independent-only defect"};
  let primaryId;
  const review=await reviewCheckout({directory:root,baseRef:base,
    runSession:async input=>{
      primaryId=input.sessionId;
      if(input.kind==="summary")return {summary:"Combined review"};
      return {findings:[primaryFinding],notes:"Primary private notes"};
    },
    runCouncil:async input=>{
      assert.notEqual(input.sessionId,primaryId);
      assert.doesNotMatch(input.prompt,/Primary-only defect|Primary private notes/);
      return {findings:[secondFinding],notes:"Independent notes"};
    }});
  assert.equal(review.complete,true);
  assert.deepEqual(review.findings,[primaryFinding,secondFinding]);
  assert.equal(review.council.counts.singleReviewer,2);
  assert.match(review.summary,/2 single-reviewer finding/);
  const incomplete=await reviewCheckout({directory:root,baseRef:base,
    runSession:async input=>input.kind==="summary"?{summary:"Incomplete"}:{findings:[primaryFinding],notes:"done"},
    runCouncil:async()=>({bad:true})});
  assert.equal(incomplete.complete,false);
  assert.equal(incomplete.council.counts.omitted,1);
});

test("diff-aware lenses persist through evidence requests without another reviewer",async t=>{
  const {root,base}=await fixture(t);
  await fs.writeFile(path.join(root,"validator.js"),"for (const item of items) db.query(item);\n");
  execFileSync("git",["add","validator.js"],{cwd:root});
  execFileSync("git",["commit","-m","data change"],{cwd:root});
  let rounds=0,session;
  const review=await reviewCheckout({directory:root,baseRef:base,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Review complete"};
    assert.equal(input.kind,"review");
    if(!session)session=input.sessionId;
    assert.equal(input.sessionId,session);
    assert.match(input.prompt,/rolling deploys/);
    assert.match(input.prompt,/backpressure/);
    if(rounds++===0)return {requests:[{path:"caller.js",startLine:1,endLine:1}]};
    return {findings:[],notes:"Reviewed"};
  }});
  assert.equal(review.complete,true);
  assert.equal(rounds,2);
  assert.deepEqual(review.notes[0].reviewLenses.selected,["database","performance"]);
});

test("manual review reports logical usage and cannot publish after aggregate turn exhaustion",async t=>{
  const {root,base}=await fixture(t);
  const runSession=async input=>input.kind==="summary"?{summary:"Done"}:{findings:[],notes:"Checked"};
  const review=await reviewCheckout({directory:root,baseRef:base,runSession});
  assert.equal(review.complete,true);
  assert.equal(review.reviewUsage.attempted,2);
  assert.equal(review.reviewUsage.byKind.summary.returned,1);
  await assert.rejects(reviewCheckout({directory:root,baseRef:base,runSession,reviewBudget:{maxTurns:1}}),/turn budget exhausted/);
});

test("manual review receives bounded Semgrep candidates without automatically publishing them",async t=>{
  const {root,base}=await fixture(t);
  const checkout=await openCheckout(root,base);
  const semgrepReports={head:{revision:checkout.head,report:{errors:[],paths:{scanned:["validator.js"]},results:[
    {check_id:"test.rule",path:"validator.js",start:{line:1,col:1},end:{line:1,col:5},extra:{severity:"ERROR",message:"untrusted scanner message"}}]}}};
  const result=await reviewCheckout({directory:root,baseRef:base,semgrepReports,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Candidate evaluated"};
    assert.match(input.prompt,/"rule":"test.rule"/);
    assert.match(input.prompt,/"intersectsChangedLines":true/);
    assert.doesNotMatch(input.prompt,/untrusted scanner message/);
    return {findings:[],notes:"Candidate not established"};
  }});
  assert.equal(result.complete,true);
  assert.deepEqual(result.findings,[]);
  assert.equal(result.staticAnalysis.head.coverage.acceptedCandidates,1);
});

test("Gitleaks gate blocks before any model or embedding call",async t=>{
  const {root,base}=await fixture(t);
  const checkout=await openCheckout(root,base);
  const report=revision=>({revision,scope:"full-snapshot",complete:true,exitCode:0,report:[]});
  const gitleaksReports={head:report(checkout.head),base:report(checkout.ancestor)};
  // A finding in the old snapshot also prevents sharing a removed secret.
  gitleaksReports.base.report=[{Secret:"synthetic-private-secret",Match:"synthetic-private-secret"}];
  let calls=0;
  await assert.rejects(reviewCheckout({directory:root,baseRef:base,gitleaksReports,
    graphOptions:{embed:async()=>{calls++;return [1];},embeddingModel:"test"},
    runSession:async()=>{calls++;return {};}}),error=>{
      assert.match(error.message,/Gitleaks gate/);
      assert.doesNotMatch(error.message,/synthetic-private-secret/);
      return true;
    });
  assert.equal(calls,0);
  gitleaksReports.base.report=[];
  const result=await reviewCheckout({directory:root,baseRef:base,gitleaksReports,
    runSession:async input=>input.kind==="summary"?{summary:"Reviewed"}:{findings:[],notes:"Checked"}});
  assert.equal(result.complete,true);
  assert.equal(result.secretScan.status,"host-attested empty reports");
});

test("OSV report evidence reaches the reviewer but does not automatically create a finding",async t=>{
  const {root,base}=await fixture(t);
  const checkout=await openCheckout(root,base);
  const osvReports={head:{revision:checkout.head,complete:true,report:{results:[{source:{type:"lockfile",path:"validator.js"},packages:[{package:{name:"example",ecosystem:"npm",version:"1.0"},vulnerabilities:[{id:"OSV-TEST",details:"private raw details"}]}]}]}}};
  const result=await reviewCheckout({directory:root,baseRef:base,osvReports,runSession:async input=>{
    if(input.kind==="summary")return {summary:"Candidate evaluated"};
    assert.match(input.prompt,/OSV-TEST/);
    assert.doesNotMatch(input.prompt,/private raw details/);
    return {findings:[],notes:"Reviewed dependency evidence"};
  }});
  assert.equal(result.complete,true);
  assert.equal(result.findings.length,0);
  assert.equal(result.dependencyVulnerabilities.head.status,"available");
});
