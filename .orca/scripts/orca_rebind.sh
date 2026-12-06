#!/usr/bin/env bash
# orca_rebind.sh — Shell wrapper for orca_rebind.py
set -euo pipefail

PYTHON="python3"
command -v python3 >/dev/null 2>&1 || PYTHON="python"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$PYTHON" "$SCRIPT_DIR/orca_rebind.py" "$@"
