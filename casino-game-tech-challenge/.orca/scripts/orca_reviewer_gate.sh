#!/usr/bin/env bash
# orca_reviewer_gate.sh — Shell wrapper for orca_reviewer_gate.py
set -euo pipefail

PYTHON="python3"
command -v python3 >/dev/null 2>&1 || PYTHON="python"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
"$PYTHON" "$SCRIPT_DIR/orca_reviewer_gate.py" "$@"
