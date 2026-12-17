FROM python:3.12-slim-bookworm
RUN pip install --no-cache-dir "semgrep==1.189.0"
WORKDIR /opt/semgrep
# A separately provided trusted local rule directory; no registry rules are bundled.
COPY --from=semgrep-rules / /opt/semgrep/rules/
COPY LICENSE.semgrep ./
RUN test -n "$(find /opt/semgrep/rules -type f \( -name '*.yml' -o -name '*.yaml' \) -print -quit)" && chmod -R a+rX /opt/semgrep/rules && chmod 0444 LICENSE.semgrep
USER 1000:1000
ENTRYPOINT ["semgrep"]
