FROM debian:bookworm-slim AS download
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates && rm -rf /var/lib/apt/lists/*
RUN set -eu; case "$TARGETARCH" in amd64|arm64) ;; *) exit 1 ;; esac; \
    file="osv-scanner_linux_$TARGETARCH"; \
    url="https://github.com/google/osv-scanner/releases/download/v2.7.1"; \
    curl -fsSL "$url/$file" -o "$file"; \
    curl -fsSL "$url/osv-scanner_SHA256SUMS" -o sums; \
    awk -v f="$file" '$2 == f || $2 == "*" f {print $1 "  " f}' sums > selected; \
    test "$(wc -l < selected)" -eq 1; sha256sum -c selected; \
    install -m 0555 "$file" /usr/local/bin/osv-scanner

FROM debian:bookworm-slim
COPY --from=download /usr/local/bin/osv-scanner /usr/local/bin/osv-scanner
# The separate local build context contains only the user's predownloaded
# public advisory database, never a reviewed checkout.
COPY --from=osv-db / /opt/osv-db/
WORKDIR /opt/osv
COPY LICENSE.osv-scanner ./
RUN test -d /opt/osv-db/osv-scalibr && chmod -R a+rX /opt/osv-db && touch empty.toml && chmod 0444 empty.toml LICENSE.osv-scanner
ENV OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY=/opt/osv-db
USER 1000:1000
ENTRYPOINT ["/usr/local/bin/osv-scanner"]
