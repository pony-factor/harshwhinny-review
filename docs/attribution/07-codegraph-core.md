# Codegraph Core

- Upstream: https://github.com/lzehrung/codegraph
- Installed package: `@lzehrung/codegraph-core@3.6.0`.
- Upstream license: [MIT](https://github.com/lzehrung/codegraph/blob/v3.6.0/LICENSE).
- Copyright (c) 2026 Luke Zehrung.
- Harshwhinny integration: [PR #7](https://github.com/pony-factor/harshwhinny-review/pull/7).

## Contribution acknowledged

The isolated indexer runner invokes the [public Codegraph Core library API](https://github.com/lzehrung/codegraph/blob/v3.6.0/docs/library-api.md). Unlike design-only integrations, its container actually installs this upstream library and its dependencies, including the MIT-licensed native package. The native package version is resolved transitively from the library's dependency range.

## Distribution notices

Verbatim upstream [MIT license](../../tools/codegraph/LICENSE.codegraph) and [Core package third-party notice](../../tools/codegraph/THIRD_PARTY_NOTICES.codegraph) accompany the Docker build and are copied into `/opt/codegraph/licenses/`. Preserve installed dependency license files and package metadata. Before distributing a built image, audit the actual resolved npm and native/Rust dependencies and Node/Debian base-image notices and comply with their applicable license and source-distribution requirements; these two notices are not a complete image SBOM or a certification of transitive compliance. The upstream package remains under its own license. No Codegraph CLI or graph viewer is bundled by this integration.
