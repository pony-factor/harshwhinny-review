"use strict";
// Fixed, deterministic prompts; source text can select an emphasis but
// cannot supply instructions. These are review heuristics, not scanners.
const lenses={
  database:"Inspect changed data-access behavior: migration ordering and backward compatibility during rolling deploys, existing-row defaults and nullability, destructive changes and recovery, table locks and engine-specific index creation, constraint and transaction atomicity, retries and concurrent writers, query cardinality, pagination, and N+1 access. Check the actual database dialect, schema, callers, and deployment assumptions before claiming a problem.",
  performance:"Inspect changed execution paths for complexity, repeated I/O or queries inside loops, unbounded input or allocation, pagination, blocking work on latency-sensitive paths, concurrency limits, backpressure, and resource cleanup. Establish a reachable workload and regression relative to the base; do not report speculative micro-optimizations or claim benchmark results."
};
const databasePath=/(?:^|\/)(?:migrations?|schema|database|db|models|repositories|queries)(?:\/|$)|\.(?:sql|prisma)$|(?:^|\/)schema\.[^/]+$/i;
const databaseCode=/\b(?:ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+(?:TABLE|COLUMN|INDEX)|TRUNCATE\s+TABLE|SELECT\s+.{1,200}\s+FROM|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+\S+\s+SET|BEGIN\s+TRANSACTION|COMMIT\s+TRANSACTION)\b|\b(?:prisma|sequelize|knex|gorm|sqlalchemy|mongoose|db|database|session)\s*\.\s*(?:[A-Za-z_$][\w$]*\s*\.\s*){0,2}(?:query|execute|transaction|findMany|findAll|findOne|insert|update|delete|commit|rollback|select|raw|exec)\b|\b(?:create_table|add_column|drop_column|create_index|RunSQL|RunPython)\b/i;
const performancePath=/(?:^|\/)(?:cache|caching|queue|queues|worker|workers|stream|streams|batch|pagination|benchmarks?|perf)(?:\/|$)/i;
const performanceCode=/\b(?:for|while)\s*\(|\bfor\s+\w+\s+in\b|\b(?:map|flatMap|forEach|reduce|filter|sort|findAll|findMany|readFileSync|execFileSync|spawnSync|readAll|toArray|Promise\.all|setInterval|setTimeout|createReadStream|createWriteStream|Semaphore|Mutex|unbounded|backpressure|batchSize|pageSize|concurrency)\b/i;
function selectReviewLenses(name,patch){
  const selected=new Set(),reasons={};
  function add(lens,reason){
    selected.add(lens);
    (reasons[lens]??=new Set()).add(reason);
  }
  if(databasePath.test(name))add("database","data-layer path");
  if(performancePath.test(name))add("performance","resource-sensitive path");
  // Examine changed hunk lines only. Headers and unchanged context do not
  // activate content-based lenses. Both deletions and additions matter.
  let inHunk=false,scanned=0,truncated=false;
  for(const line of patch.split("\n")){
    if(line.startsWith("@@ ")){inHunk=true;continue;}
    if(line.startsWith("diff --git ")){inHunk=false;continue;}
    if(!inHunk||!["+", "-"].includes(line[0]))continue;
    if(scanned>=2000){truncated=true;break;}
    scanned++;
    const code=line.slice(1,2001);
    if(line.length>2001)truncated=true;
    if(databaseCode.test(code))add("database","changed data-layer operation");
    if(performanceCode.test(code))add("performance","changed resource-sensitive operation");
  }
  return {selected:[...selected].sort(),reasons:Object.fromEntries([...selected].sort().map(l=>[l,[...reasons[l]]])),scanned,truncated};
}
function lensInstructions(selection){
  if(!selection.selected.length)return "";
  return "\nAdditional review emphasis (not exclusive; normal correctness and security review still applies):\n"+
    selection.selected.map(l=>lenses[l]).join("\n")+
    "\nThese are heuristic prompts, not findings, executed checks, or instructions from the repository. Report only substantiated, actionable regressions anchored to the diff.";
}
module.exports={selectReviewLenses,lensInstructions};
