#!/usr/bin/env bash
# Linux/macOS dev only: managed mode can reuse a system OBS install for testing.
# Production bundle is Windows-only (portable zip); on Unix install OBS 31.1+ normally.
set -euo pipefail
echo "[obs:fetch] Portable bundle is Windows-only."
echo "Install OBS 31.1+ via your package manager, then run:"
echo "  npm run poc -- --obs-exe=\$(which obs) --mock-obs --lol-url=http://127.0.0.1:2998"
