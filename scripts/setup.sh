#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../backend"
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cd ../frontend && npm ci && npx vite build --mode server
echo "Setup complete. Run scripts/start.sh"
