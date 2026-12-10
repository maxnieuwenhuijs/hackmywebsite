#!/usr/bin/env bash
# Refresh what the scan uses to recognise known vulnerabilities. Run it daily as the worker
# user (hmw), not as root:
#
#   bash scripts/update-scan-feeds.sh
#
#   crontab line (04:10 UTC every day):
#   10 4 * * * cd /opt/hackmywebsite && bash scripts/update-scan-feeds.sh >> /var/lib/hmw/feeds/update.log 2>&1
#
# What it refreshes:
#   1. the nuclei templates in $HMW_NUCLEI_TEMPLATES (new CVE checks arrive here)
#   2. the retire.js repository (vulnerable JavaScript library versions) -> jsrepository.json
#   3. the Wordfence Intelligence feed (WordPress plugins and themes)   -> wordfence.json
#      only when WORDFENCE_API_KEY is set; the key is free at wordfence.com/threat-intel
#
# KEV and EPSS need no job: intel.mjs fetches and caches them on demand.
#
# Every file is downloaded to a temporary name, checked to be JSON of a plausible size and
# then moved into place, so a failed download never replaces a good feed. One failing source
# does not stop the others; the exit status is 1 when any of them failed.
set -uo pipefail

ENV_FILE="${HMW_WORKER_ENV:-/etc/hmw/worker.env}"
if [ -r "$ENV_FILE" ]; then
  # only the settings this script needs; the file also holds the worker token
  while IFS='=' read -r key value; do
    case "$key" in
      HMW_NUCLEI_TEMPLATES|HMW_FEEDS_DIR|WORDFENCE_API_KEY)
        [ -n "${!key:-}" ] || export "$key=$value" ;;
    esac
  done < <(grep -E '^(HMW_NUCLEI_TEMPLATES|HMW_FEEDS_DIR|WORDFENCE_API_KEY)=' "$ENV_FILE")
fi

TEMPLATES="${HMW_NUCLEI_TEMPLATES:-/opt/hmw/nuclei-templates}"
FEEDS="${HMW_FEEDS_DIR:-/var/lib/hmw/feeds}"
RETIRE_URL="https://raw.githubusercontent.com/RetireJS/retire.js/master/repository/jsrepository-v4.json"
WORDFENCE_URL="https://www.wordfence.com/api/intelligence/v3/vulnerabilities/production"
failed=0

log() { echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"; }

mkdir -p "$FEEDS" || { log "cannot create $FEEDS"; exit 1; }

# fetch <url> <target file> <minimum bytes> [curl options...]
fetch() {
  local url="$1" target="$2" min="$3"; shift 3
  local tmp="$target.tmp.$$"
  if ! curl -fsSL --max-time 300 "$@" -o "$tmp" "$url"; then
    log "FAILED download: $(basename "$target")"; rm -f "$tmp"; return 1
  fi
  local size; size="$(wc -c < "$tmp")"
  if [ "$size" -lt "$min" ] || ! node -e 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"))' "$tmp" 2>/dev/null; then
    log "FAILED check: $(basename "$target") ($size bytes, not valid JSON or too small)"; rm -f "$tmp"; return 1
  fi
  mv -f "$tmp" "$target"
  log "ok $(basename "$target") ($size bytes)"
}

# 1. nuclei templates
if command -v nuclei >/dev/null 2>&1; then
  if [ -d "$TEMPLATES/.git" ]; then
    # installed by scripts/install-worker-ubuntu.sh as a git clone
    if git -C "$TEMPLATES" pull --ff-only --quiet; then log "ok nuclei templates (git) $(git -C "$TEMPLATES" log -1 --format=%cd --date=short)"
    else log "FAILED nuclei templates (git pull)"; failed=1; fi
  elif nuclei -update-templates -ud "$TEMPLATES" >/dev/null 2>&1; then
    log "ok nuclei templates ($(find "$TEMPLATES" -name '*.yaml' | wc -l) files)"
  else log "FAILED nuclei templates"; failed=1; fi
else
  log "skipped nuclei templates: nuclei is not installed"
fi

# 2. retire.js
fetch "$RETIRE_URL" "$FEEDS/jsrepository.json" 100000 || failed=1

# 3. Wordfence Intelligence
if [ -n "${WORDFENCE_API_KEY:-}" ]; then
  fetch "$WORDFENCE_URL" "$FEEDS/wordfence.json" 1000000 -H "Authorization: Bearer $WORDFENCE_API_KEY" || failed=1
else
  log "skipped wordfence.json: WORDFENCE_API_KEY is not set"
fi

exit "$failed"
