#!/usr/bin/env bash
# Store the OrcaRouter key for this worker host.
#
# That is all a worker needs to run Orca: the worker chooses the model per claimed run
# (Elite/premium -> Orca Ultra, normal -> Orca Flash) and passes the matching DSH patch overlay
# itself (worker/model-orca-*.patch.yml via `dsh --patch`), so no Orca profile has to be
# installed up front and HMW_SCAN_MODEL/HMW_SCAN_PROVIDER only stay as the fallback default.
#
# Run it on the worker host as the worker user (no sudo):
#
#   ORCAROUTER_API_KEY='sk-...' bash scripts/worker-set-orca.sh
#   bash scripts/worker-set-orca.sh --key-file /run/secrets/orcarouter
#
# What it does:
#   1. stores ORCAROUTER_API_KEY in $DSH_HOME/.credentials.yaml (mode 600), replacing an old value;
#   2. copies it to /var/lib/hmw/.dsh/.credentials.yaml when that home exists (systemd unit);
#   3. optionally runs the DSH smoke test (skip with --no-smoke) and restarts the tmux worker.
#
# The legacy flags --model / --pricing are accepted and ignored: the model and the pricing file
# are chosen per run from the claim. The key never leaves the host: it is read from the
# environment or from --key-file.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
KEY="${ORCAROUTER_API_KEY:-}"
KEY_FILE=""
SMOKE=1
RESTART=1

while [ $# -gt 0 ]; do
  case "$1" in
    --model|--pricing)
      echo "note: $1 is ignored; the worker chooses the model per run (Elite -> Orca Ultra, normal -> Orca Flash)" >&2
      shift
      if [ $# -gt 0 ]; then shift; fi
      ;;
    --key-file) KEY_FILE="$2"; shift 2 ;;
    --no-smoke) SMOKE=0; shift ;;
    --smoke) SMOKE=1; shift ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$KEY" ] && [ -n "$KEY_FILE" ]; then KEY="$(tr -d '\r\n' < "$KEY_FILE")"; fi
if [ -z "$KEY" ] && [ -t 0 ]; then
  read -r -s -p "OrcaRouter API key: " KEY; echo
fi
[ -n "$KEY" ] || { echo "error: set ORCAROUTER_API_KEY, pass --key-file, or type it at the prompt" >&2; exit 1; }
case "$KEY" in *[!A-Za-z0-9._-]*) echo "error: the key looks malformed" >&2; exit 1 ;; esac
[ -f "$REPO_ROOT/worker/scan-adapter.mjs" ] || { echo "error: this is not a worker checkout of the repository" >&2; exit 1; }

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

echo "==> model selection"
echo "the worker now picks the model per run from the claim; no profile or env change is needed."
echo "HMW_SCAN_MODEL/HMW_SCAN_PROVIDER (if set in a worker env file) are only the DeepSeek fallback."

if [ "$SMOKE" = "1" ] && [ -f "$REPO_ROOT/scripts/linux-dsh-smoke.mjs" ]; then
  echo "==> optional DSH smoke test (the model switch itself is per run, not tested here)"
  if ! ( cd "$REPO_ROOT" && PATH="$HOME/.local/bin:$PATH" node scripts/linux-dsh-smoke.mjs 2>&1 | tail -6 ); then
    echo "warning: the smoke test failed; it is optional and does not affect the stored key" >&2
  fi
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
echo "Done. The worker can now run Orca: Elite claims go to Orca Ultra, normal claims to Orca Flash."
