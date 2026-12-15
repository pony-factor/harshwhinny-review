"""Build a synthetic advisory database for the CI smoke test only."""
import json
import sys
import zipfile
from pathlib import Path

root = Path(sys.argv[1]) / "osv-scalibr" / "npm"
root.mkdir(parents=True, exist_ok=True)
advisory = {
    "schema_version": "1.6.0", "id": "GHSA-2222-3333-4444",
    "modified": "2025-01-01T00:00:00Z", "published": "2025-01-01T00:00:00Z",
    "summary": "Synthetic CI fixture; not a real advisory",
    "affected": [{"package": {"ecosystem": "npm", "name": "ansi-html",
                              "purl": "pkg:npm/ansi-html"},
                  "ranges": [{"type": "SEMVER", "events": [
                      {"introduced": "0"}, {"fixed": "0.0.8"}]}]}]
}
with zipfile.ZipFile(root / "all.zip", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr(advisory["id"] + ".json", json.dumps(advisory))
