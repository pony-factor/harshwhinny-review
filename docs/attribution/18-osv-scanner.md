# OSV-Scanner

- Upstream: https://github.com/google/osv-scanner
- Upstream license: [Apache-2.0](https://github.com/google/osv-scanner/blob/main/LICENSE)
- Upstream credit: Google and OSV-Scanner contributors.
- Harshwhinny integration: [PR #18](https://github.com/pony-factor/harshwhinny-review/pull/18).

## Contribution acknowledged

Dependency vulnerability report interoperability and advisory alias grouping; see the upstream [JSON output documentation](https://github.com/google/osv-scanner/blob/main/docs/output.md).

## Scope

The adapter accepts separately generated scanner JSON. It bundles no OSV-Scanner executable, source files, or vulnerability database. The scanner's Apache license does not automatically apply to the contents of every advisory or third-party database. Check applicable licenses and notices before distributing scanner or advisory artifacts. This acknowledgment does not change the upstream license or imply endorsement.

## User-requested local scanner

The optional image installs [OSV-Scanner v2.7.1](https://github.com/google/osv-scanner/releases/tag/v2.7.1), with release checksum verification and the original [Apache-2.0 license](../../tools/osv-scanner/LICENSE.osv-scanner). The user supplies a local offline advisory database as a separate build context. No upstream advisory database is bundled in Harshwhinny source, and advisory licenses may differ from the scanner license. The CI database is synthetic. Review execution is offline and does not use the OSV API. Preserve applicable notices when distributing the image and review its base-image and database terms.
