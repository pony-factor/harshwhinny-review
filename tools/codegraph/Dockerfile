# Published Codegraph GNU native addons are built on Ubuntu 24.04 or newer.
FROM node:22-trixie-slim
WORKDIR /opt/codegraph
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund --save-exact @lzehrung/codegraph-core@3.6.0 smol-toml@1.9.1
COPY runner.mjs /opt/codegraph/runner.mjs
COPY LICENSE.codegraph THIRD_PARTY_NOTICES.codegraph /opt/codegraph/licenses/
USER 1000:1000
# Fail during trusted image preparation if the native addon or graph API cannot load.
RUN node --input-type=module -e 'import "@lzehrung/codegraph-native"; import {collectGraph} from "@lzehrung/codegraph-core/graphs"; if (typeof collectGraph !== "function") throw Error("Missing graph API");'
ENTRYPOINT ["node","/opt/codegraph/runner.mjs"]
