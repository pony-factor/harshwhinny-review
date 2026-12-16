# SCIP

- Upstream: https://github.com/scip-code/scip
- Upstream license: [Apache-2.0](https://github.com/scip-code/scip/blob/main/LICENSE)
- Upstream credit: SCIP project contributors (no project-specific copyright line found in the root license).
- Harshwhinny integration: [PR #8](https://github.com/pony-factor/harshwhinny-review/pull/8).

## Contribution acknowledged

Symbol index format and [protocol schema](https://github.com/scip-code/scip/blob/main/scip.proto); [CLI JSON output](https://github.com/scip-code/scip/blob/main/docs/CLI.md#scip-print).

## Scope

Interoperability adapter for separately generated JSON; no SCIP source, generated protocol library, or indexer is bundled. This acknowledgment does not change the upstream license or imply endorsement.

## Automatic indexer

The optional image installs [@sourcegraph/scip-typescript 0.6.2](https://github.com/sourcegraph/scip-typescript/tree/v0.6.2), maintained by Sourcegraph Code Intelligence contributors, under Apache-2.0. Its original [license](../../tools/scip-typescript/LICENSE.scip-typescript) is included. The independently implemented bounded decoder follows the [SCIP protobuf schema](https://github.com/scip-code/scip/blob/c3a4ab4db743a9bbd5a056edb79b5a0aa2394246/scip.proto) and does not bundle the schema or generated upstream code. Installed dependencies and base image retain their own license terms.
