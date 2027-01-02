#!/bin/bash
# The tests of the Python in research/, which is no workspace. They use made-up data alone. The
# versions are those of the Study workflow.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

pipx run --spec uv==0.13.10 uv run -q --no-project --python 3.13 \
  --with httpx==0.29.0 --with pandas==3.1.2 --with pyarrow==27.0.0 \
  --with scipy==1.18.1 --with numpy==2.6.0 --with pytest==9.2.0 \
  pytest research
