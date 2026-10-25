#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${1:-}" != "--scenario" || $# -ne 2 ]]; then
  echo 'Usage: bash scripts/demo.sh --scenario payments|freeze|clawback|oracle|all' >&2
  exit 2
fi
case "$2" in payments|freeze|clawback|oracle|all) exec node scripts/demo.mjs "$2" ;; *) exit 2 ;; esac
