#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  00-accounts|10-assets|20-deploy|30-authorize) exec node scripts/demo.mjs setup "${2:-interactive}" "$1" ;;
  *) echo 'Usage: bash scripts/setup.sh 00-accounts|10-assets|20-deploy|30-authorize [fixture]' >&2; exit 2 ;;
esac
