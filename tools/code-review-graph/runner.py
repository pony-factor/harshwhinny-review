"""Trusted local entrypoint; never load or execute reviewed repository code."""
import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path("/work/repo")
DATA = Path("/work/graph")
MAX_BYTES = 24 * 1024 * 1024

def main():
    # Both the graph database and upstream writes stay in disposable tmpfs.
    # Do not reuse repository-supplied graph state or VCS metadata.
    Path("/work/home").mkdir()
    shutil.copytree("/opt/crg/grammar-cache", "/tmp/grammar-cache")
    shutil.copytree("/snapshot", ROOT, ignore=shutil.ignore_patterns(
        ".git", ".svn", ".code-review-graph", ".code-review-graph.db",
        ".code-review-graph.db-wal", ".code-review-graph.db-shm"
    ))
    for command in (
        ["code-review-graph", "build", "--repo", str(ROOT), "--data-dir", str(DATA), "--skip-flows", "--quiet"],
        ["code-review-graph", "visualize", "--repo", str(ROOT), "--data-dir", str(DATA), "--format", "json"],
    ):
        subprocess.run(command, cwd="/work", check=True, stdout=sys.stderr)
    output = DATA / "graph.json"
    if output.stat().st_size > MAX_BYTES:
        raise ValueError("Graph export exceeds budget")
    with output.open(encoding="utf-8") as stream:
        graph = json.load(stream)
    # Only interface fields; never return docstrings, source, signatures,
    # free-form graph metadata, or diagnostics.
    result = {
        "nodes": [{"qualified_name": n["qualified_name"], "file_path": n["file_path"]}
                  for n in graph["nodes"]],
        "edges": [{"source": e["source"], "target": e["target"], "kind": e["kind"]}
                  for e in graph["edges"]],
    }
    encoded = json.dumps(result, ensure_ascii=False, separators=(",", ":"))
    if len(encoded.encode("utf-8")) > MAX_BYTES:
        raise ValueError("Graph output exceeds budget")
    sys.stdout.write(encoded)

if __name__ == "__main__":
    main()
