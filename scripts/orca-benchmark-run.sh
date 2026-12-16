#!/usr/bin/env bash
set -euo pipefail
cd /opt/hackmywebsite
export PATH="$HOME/.local/node/bin:$HOME/.npm-global/bin:$PATH"
export DSH_LLM_PROVIDER=orca
export HMW_BENCH_TARGET="${HMW_BENCH_TARGET:-https://reislastminute.nl}"
export HMW_BENCH_BUDGET="${HMW_BENCH_BUDGET:-8}"
export HMW_BENCH_MODEL="${HMW_BENCH_MODEL:-orca/orcacyber-flash-1214}"
export DSH_PRICING_FILE="${DSH_PRICING_FILE:-/opt/hackmywebsite/pricing.orca-flash.json}"
exec node scripts/orca-benchmark-arm.mjs
