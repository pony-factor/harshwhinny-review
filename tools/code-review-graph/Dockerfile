FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir "code-review-graph @ git+https://github.com/tirth8205/code-review-graph.git@82ee979f3cf0802434dfdf529e20b5b7bdfde92f"
# Grammar downloads happen during the trusted image build, never during a review.
RUN mkdir -p /opt/crg/grammar-cache && XDG_CACHE_HOME=/opt/crg/grammar-cache TREE_SITTER_LANGUAGE_PACK_CACHE_DIR=/opt/crg/grammar-cache python -c "from tree_sitter_language_pack import get_parser; [get_parser(lang) for lang in ('python','javascript','typescript','tsx','go','rust','java','c','cpp','ruby','php','bash','json','yaml','html','css')]"
RUN chmod -R a+rX /opt/crg/grammar-cache
WORKDIR /opt/crg
COPY runner.py LICENSE.code-review-graph ./
RUN chmod 0444 runner.py LICENSE.code-review-graph
USER 1000:1000
ENTRYPOINT ["python", "/opt/crg/runner.py"]
