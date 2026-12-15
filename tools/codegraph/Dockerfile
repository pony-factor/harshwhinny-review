FROM node:22-bookworm-slim
WORKDIR /opt/codegraph
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund --save-exact @lzehrung/codegraph-core@3.6.0
COPY runner.mjs /opt/codegraph/runner.mjs
COPY LICENSE.codegraph THIRD_PARTY_NOTICES.codegraph /opt/codegraph/licenses/
USER 1000:1000
ENTRYPOINT ["node","/opt/codegraph/runner.mjs"]
