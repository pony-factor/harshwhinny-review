FROM node:22-trixie-slim
WORKDIR /opt/codegraph
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund --save-exact @lzehrung/codegraph-core@3.6.0
COPY runner.mjs /opt/codegraph/runner.mjs
COPY LICENSE.codegraph THIRD_PARTY_NOTICES.codegraph /opt/codegraph/licenses/
USER 1000:1000
# Fail the image build if the published native addon cannot load on this runtime.
RUN node --input-type=module -e 'import {supportedLanguageIds} from "@lzehrung/codegraph-native"; if (!supportedLanguageIds().includes("typescript")) throw Error("Codegraph TypeScript grammar unavailable");'
ENTRYPOINT ["node","/opt/codegraph/runner.mjs"]
