#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
node --input-type=module -e 'import {readFileSync} from "node:fs"; import {createHash} from "node:crypto"; const hash=createHash("sha256").update(readFileSync("IMPLEMENTATION_PLAN.md")).digest("hex"); if(!readFileSync("IMPLEMENTATION_BRIEF.md","utf8").includes(hash)) throw Error("Brief source hash differs from implementation plan"); console.log(`Brief matches plan ${hash}`);'
