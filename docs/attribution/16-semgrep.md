# Semgrep

- Upstream: https://github.com/semgrep/semgrep
- Upstream license: [LGPL-2.1](https://github.com/semgrep/semgrep/blob/develop/LICENSE)
- Upstream credit: Semgrep contributors; Semgrep interface schema NOTICE credits Semgrep, Inc..
- Harshwhinny integration: [PR #16](https://github.com/pony-factor/harshwhinny-review/pull/16).

## Contribution acknowledged

Community scanner JSON interoperability using the [Semgrep interface schema](https://github.com/semgrep/semgrep-interfaces/blob/main/semgrep_output_v1.jsonschema).

## Scope

This adapter reads externally generated JSON; it bundles neither the scanner nor its rules, implementation, or schema file. The interface repository has its own [LGPL-2.1 license](https://github.com/semgrep/semgrep-interfaces/blob/main/LICENSE) and [NOTICE](https://github.com/semgrep/semgrep-interfaces/blob/main/NOTICE). Rule packs and proprietary Semgrep products may carry different terms. Select and verify scanner and rule licenses before distributing or running additional components; no permission to use restricted rules follows from the community engine license. This acknowledgment does not change the upstream license or imply endorsement.
