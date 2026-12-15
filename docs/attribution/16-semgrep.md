# Semgrep

- Upstream: https://github.com/semgrep/semgrep
- Upstream license: [LGPL-2.1](https://github.com/semgrep/semgrep/blob/develop/LICENSE)
- Upstream credit: Semgrep contributors; Semgrep interface schema NOTICE credits Semgrep, Inc..
- Harshwhinny integration: [PR #16](https://github.com/pony-factor/harshwhinny-review/pull/16).

## Contribution acknowledged

Community scanner JSON interoperability using the [Semgrep interface schema](https://github.com/semgrep/semgrep-interfaces/blob/main/semgrep_output_v1.jsonschema).

## Scope

This adapter reads externally generated JSON; it bundles neither the scanner nor its rules, implementation, or schema file. The interface repository has its own [LGPL-2.1 license](https://github.com/semgrep/semgrep-interfaces/blob/main/LICENSE) and [NOTICE](https://github.com/semgrep/semgrep-interfaces/blob/main/NOTICE). Rule packs and proprietary Semgrep products may carry different terms. Select and verify scanner and rule licenses before distributing or running additional components; no permission to use restricted rules follows from the community engine license. This acknowledgment does not change the upstream license or imply endorsement.

## Local scanner execution

The optional image installs [Semgrep Community Edition v1.189.0](https://github.com/semgrep/semgrep/tree/v1.189.0), uses the OSS engine, and includes the original [LGPL-2.1 license](../../tools/semgrep/LICENSE.semgrep). The user supplies a separately licensed local rule directory at image-build time. No upstream commercial or restricted rule packs are bundled; the included CI rule is independently written. The container is intended for local use; redistribution requires separate verification of applicable LGPL source and relinking obligations, dependencies, base image and rule terms. Upstream source is available at the pinned tag.
