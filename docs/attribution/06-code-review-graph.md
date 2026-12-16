# code-review-graph

- Upstream: https://github.com/tirth8205/code-review-graph
- Upstream license: [MIT](https://github.com/tirth8205/code-review-graph/blob/staging/LICENSE)
- Upstream credit: Copyright (c) 2026 Tirth Kanani.
- Harshwhinny integration: [PR #6](https://github.com/pony-factor/harshwhinny-review/pull/6).

## Contribution acknowledged

Graph export schema and relationship types; see [export implementation](https://github.com/tirth8205/code-review-graph/blob/staging/code_review_graph/exports.py) and [graph visualization](https://github.com/tirth8205/code-review-graph/blob/staging/code_review_graph/visualization.py).

## Scope

Interoperability adapter for separately generated data, with an optional separately built local runner as documented below. This acknowledgment does not change the upstream license or imply endorsement.

## Local runner

The automatic generator installs the upstream package at [commit 82ee979](https://github.com/tirth8205/code-review-graph/commit/82ee979f3cf0802434dfdf529e20b5b7bdfde92f) in an optional local Docker image, and includes its verbatim [MIT license](../../tools/code-review-graph/LICENSE.code-review-graph). No upstream source is copied into Harshwhinny itself. The resolved Python dependencies and base image retain their respective licenses and distribution requirements.
