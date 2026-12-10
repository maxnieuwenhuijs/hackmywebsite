#!/usr/bin/env bash
# Switch this worker host from the DeepSeek default to OrcaRouter (the production scan model).
#
# Run it on the worker host as the worker user (no sudo):
#
#   ORCAROUTER_API_KEY='sk-...' bash scripts/worker-set-orca.sh
#   ORCAROUTER_API_KEY='sk-...' bash scripts/worker-set-orca.sh --model orca/orcacyber-ultra-1.0 --pricing pricing.orca-ultra.json
#
# What it does:
#   1. stores ORCAROUTER_API_KEY in ~/.dsh/.credentials.yaml (mode 600), replacing an old value;
#   2. installs docs/deepseek/headless-orca.cordis.patch.yml as the headless DSH profile (backup first),
#      switching the default model when --model asks for Ultra;
#   3. points ~/hmw-worker.env at the Orca pricing file, model and provider;
#   4. runs the DSH smoke test (skip with --no-smoke) and restarts the tmux worker if it runs.
#
# The key never leaves the host: it is read from the environment or from --key-file.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
HMW_ENV="${HMW_ENV:-$HOME/hmw-worker.env}"
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
MODEL="orca/orcacyber-flash-1.0"
PRICING="pricing.orca-flash.json"
KEY="${ORCAROUTER_API_KEY:-}"
KEY_FILE=""
SMOKE=1
RESTART=1

while [ $# -gt 0 ]; do
  case "$1" in
    --model) MODEL="$2"; shift 2 ;;
    --pricing) PRICING="$2"; shift 2 ;;
    --key-file) KEY_FILE="$2"; shift 2 ;;
    --no-smoke) SMOKE=0; shift ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$KEY" ] && [ -n "$KEY_FILE" ]; then KEY="$(tr -d '\r\n' < "$KEY_FILE")"; fi
if [ -z "$KEY" ] && [ -t 0 ]; then
  read -r -s -p "OrcaRouter API key: " KEY; echo
fi
[ -n "$KEY" ] || { echo "error: set ORCAROUTER_API_KEY, pass --key-file, or type it at the prompt" >&2; exit 1; }
case "$KEY" in *[!A-Za-z0-9._-]*) echo "error: the key looks malformed" >&2; exit 1 ;; esac
[ -f "$HMW_ENV" ] || { echo "error: $HMW_ENV not found (is the worker registered?)" >&2; exit 1; }
[ -f "$REPO_ROOT/docs/deepseek/headless-orca.cordis.patch.yml" ] || { echo "error: Orca profile missing in the checkout" >&2; exit 1; }
[ -f "$REPO_ROOT/$PRICING" ] || { echo "error: $REPO_ROOT/$PRICING not found" >&2; exit 1; }

echo "==> credentials"
mkdir -p "$DSH_HOME_DIR"
touch "$DSH_HOME_DIR/.credentials.yaml"
chmod 600 "$DSH_HOME_DIR/.credentials.yaml"
if grep -q '^ORCAROUTER_API_KEY:' "$DSH_HOME_DIR/.credentials.yaml"; then
  sed -i -E "s#^ORCAROUTER_API_KEY:.*#ORCAROUTER_API_KEY: ${KEY//#/\\#}#" "$DSH_HOME_DIR/.credentials.yaml"
else
  printf 'ORCAROUTER_API_KEY: %s\n' "$KEY" >> "$DSH_HOME_DIR/.credentials.yaml"
fi
echo "stored in $DSH_HOME_DIR/.credentials.yaml (mode $(stat -c '%a' "$DSH_HOME_DIR/.credentials.yaml"))"
# The systemd unit may use another DSH home (/var/lib/hmw/.dsh); keep it in step when it exists.
if [ -d /var/lib/hmw/.dsh ] && [ -w /var/lib/hmw/.dsh ]; then
  install -m 600 "$DSH_HOME_DIR/.credentials.yaml" /var/lib/hmw/.dsh/.credentials.yaml
  echo "also copied to /var/lib/hmw/.dsh/.credentials.yaml"
fi

echo "==> headless profile"
PROFILE="$DSH_HOME_DIR/profiles/headless/cordis.patch.yml"
mkdir -p "$DSH_HOME_DIR/profiles/headless"
cp -a "$PROFILE" "$PROFILE.backup-$(date -u +%Y%m%dT%H%M%SZ)" 2>/dev/null || true
cp "$REPO_ROOT/docs/deepseek/headless-orca.cordis.patch.yml" "$PROFILE"
case "$MODEL" in
  *ultra*)
    sed -i 's#model: orca/orcacyber-flash-1.0#model: orca/orcacyber-ultra-1.0#' "$PROFILE"
    sed -i '/reasoningEffort: high/d' "$PROFILE"
    echo "profile set to $MODEL (reasoningEffort removed)"
    ;;
  *)
    echo "profile set to $MODEL"
    ;;
esac

echo "==> worker environment"
for envfile in "$HMW_ENV" /etc/hmw/worker.env; do
  [ -f "$envfile" ] || continue
  [ -w "$envfile" ] || { echo "skip $envfile (not writable)"; continue; }
  sed -i -E \
    -e "s#^DSH_PRICING_FILE=.*#DSH_PRICING_FILE=$REPO_ROOT/$PRICING#" \
    -e "s#^HMW_SCAN_MODEL=.*#HMW_SCAN_MODEL=$MODEL#" \
    -e "s#^HMW_SCAN_PROVIDER=.*#HMW_SCAN_PROVIDER=orca#" "$envfile"
  grep -q '^DSH_LLM_PROVIDER=' "$envfile" || echo 'DSH_LLM_PROVIDER=orca' >> "$envfile"
  echo "updated $envfile"
  grep -E '^(DSH_PRICING_FILE|HMW_SCAN_MODEL|HMW_SCAN_PROVIDER|DSH_LLM_PROVIDER)=' "$envfile"
done
# The systemd unit has its own headless profile in its DSH home.
if [ -d /var/lib/hmw/.dsh/profiles/headless ] && [ -w /var/lib/hmw/.dsh/profiles/headless ]; then
  cp -a "$PROFILE" /var/lib/hmw/.dsh/profiles/headless/cordis.patch.yml
  echo "profile also installed in /var/lib/hmw/.dsh/profiles/headless/"
fi

if [ "$SMOKE" = "1" ]; then
  echo "==> smoke test through OrcaRouter"
  cd "$REPO_ROOT"
  PATH="$HOME/.local/bin:$PATH" DSH_LLM_PROVIDER=orca node scripts/linux-dsh-smoke.mjs 2>&1 | tail -6
fi

if [ "$RESTART" = "1" ]; then
  if tmux has-session -t hmw-worker 2>/dev/null; then
    echo "==> restarting the tmux worker"
    tmux kill-session -t hmw-worker
    : >> "$HOME/hmw-worker.log"
    tmux new-session -d -s hmw-worker "$HOME/run-worker.sh >> $HOME/hmw-worker.log 2>&1"
    sleep 6
    tail -3 "$HOME/hmw-worker.log"
  elif systemctl is-enabled --quiet hmw-worker 2>/dev/null; then
    echo "==> the systemd unit runs the worker: run 'sudo systemctl restart hmw-worker' now"
  else
    echo "note: no tmux worker and no enabled unit; start it the way this host runs it"
  fi
fi

echo
echo "Done. The worker now reports model $MODEL and provider orca; keep HMW_SCAN_PROVIDER in the"
echo "portal copy (/etc/hmw/worker.env) in sync if that file is used instead of ~/hmw-worker.env."
