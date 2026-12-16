FROM node:24-bookworm-slim
RUN npm install --global --ignore-scripts --no-audit --no-fund @sourcegraph/scip-typescript@0.6.2
WORKDIR /opt/scip
COPY runner.cjs LICENSE.scip-typescript ./
RUN chmod 0444 runner.cjs LICENSE.scip-typescript
USER 1000:1000
ENTRYPOINT ["node", "/opt/scip/runner.cjs"]
