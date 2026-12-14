#!/usr/bin/env bash
# Install everything the scan worker needs on a clean Ubuntu 24.04 (or 22.04) host:
# Node 24, the DeepSeek Harness CLI, nuclei with templates, Chromium, and the system packages
# the report pipeline and the browser tooling need.
#
#   sudo bash scripts/install-worker-ubuntu.sh              # install and verify
#   sudo bash scripts/install-worker-ubuntu.sh --check      # only verify what is installed
#   sudo HMW_START_WORKER=1 bash scripts/install-worker-ubuntu.sh   # also enable the service
#
# Safe to run again: every step checks first and only installs what is missing.
# The worker runs as user `hmw` from the repository clone at /opt/hackmywebsite, with its
# environment in /etc/hmw/worker.env (copied from deploy/worker.env.example on first run,
# mode 600). Fill that file before starting the worker: the token and the model keys are not
# created by this script.
#
# This script installs the WORKER host. The portal host only needs Docker and Compose.
set -euo pipefail

HMW_USER="${HMW_USER:-hmw}"
HMW_REPO="${HMW_REPO:-/opt/hackmywebsite}"
HMW_STATE="${HMW_STATE:-/var/lib/hmw}"
NUCLEI_TEMPLATES_DIR="${NUCLEI_TEMPLATES_DIR:-/opt/hmw/nuclei-templates}"
NODE_MAJOR="${NODE_MAJOR:-24}"
NODE_MIN_MINOR="${NODE_MIN_MINOR:-9}"
DSH_VERSION="${DSH_VERSION:-latest}"
NUCLEI_VERSION="${NUCLEI_VERSION:-latest}"
SKIP_CHROMIUM="${SKIP_CHROMIUM:-0}"
SKIP_PLAYWRIGHT="${SKIP_PLAYWRIGHT:-0}"
CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=1 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

log()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[33mwarning: %s\033[0m\n' "$*" >&2; }
die()  { printf '\033[31merror: %s\033[0m\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

# ---------------------------------------------------------------------------- checks
need_root() { [ "$(id -u)" -eq 0 ] || die "run this with sudo"; }

check_all() {
  local failed=0
  echo
  echo "Worker host check"
  echo "-----------------"
  if have node; then
    local version; version="$(node --version)"
    echo "node:            $version  ($(command -v node))"
    if [ "$(node -p 'process.versions.node.split(".")[0]')" -lt "$NODE_MAJOR" ]; then
      echo "  ^ too old, needs Node $NODE_MAJOR.$NODE_MIN_MINOR or newer"; failed=1
    fi
  else echo "node:            MISSING"; failed=1; fi
  if have dsh; then echo "dsh:             $(dsh --version 2>/dev/null | head -1)  ($(command -v dsh))"; else echo "dsh:             MISSING"; failed=1; fi
  if have nuclei; then echo "nuclei:          $(nuclei -version 2>&1 | head -1)  ($(command -v nuclei))"; else echo "nuclei:          MISSING"; failed=1; fi
  if [ -d "$NUCLEI_TEMPLATES_DIR" ]; then
    echo "nuclei templates: $NUCLEI_TEMPLATES_DIR ($(find "$NUCLEI_TEMPLATES_DIR" -name '*.yaml' 2>/dev/null | wc -l) templates)"
  else echo "nuclei templates: MISSING ($NUCLEI_TEMPLATES_DIR)"; failed=1; fi
  if [ "$SKIP_CHROMIUM" = "1" ]; then
    echo "chromium:        skipped (SKIP_CHROMIUM=1)"
  elif chrome_usable; then
    for candidate in chromium chromium-browser google-chrome google-chrome-stable; do
      if have "$candidate" && "$candidate" --version >/dev/null 2>&1; then
        echo "chromium:        $(command -v "$candidate") ($("$candidate" --version 2>/dev/null | head -1))"; break
      fi
    done
  else
    echo "chromium:        MISSING (or a broken snap stub)"; failed=1
  fi
  if [ -f "$HMW_REPO/worker/worker.mjs" ]; then echo "repo:            $HMW_REPO"; else echo "repo:            MISSING ($HMW_REPO/worker/worker.mjs)"; failed=1; fi
  if [ -d "$HMW_REPO/scans" ]; then
    echo "scan directory:  $HMW_REPO/scans (owner $(stat -c '%U' "$HMW_REPO/scans"))"
    [ "$(stat -c '%U' "$HMW_REPO/scans")" = "$HMW_USER" ] || { echo "  ^ must be writable by $HMW_USER (the engine writes the scan dir there)"; failed=1; }
  else echo "scan directory:  MISSING ($HMW_REPO/scans)"; failed=1; fi
  if id "$HMW_USER" >/dev/null 2>&1; then echo "worker user:     $HMW_USER"; else echo "worker user:     MISSING ($HMW_USER)"; failed=1; fi
  if [ -f /etc/hmw/worker.env ]; then echo "worker env:      /etc/hmw/worker.env (mode $(stat -c '%a' /etc/hmw/worker.env))"; else echo "worker env:      MISSING (/etc/hmw/worker.env)"; failed=1; fi
  if [ -x "$HMW_STATE/.venvs/mit/bin/mitmdump" ]; then
    echo "mitmproxy:       $HMW_STATE/.venvs/mit/bin/mitmdump"
  else
    echo "mitmproxy:       missing (optional: the full request log needs it; scans still run)"
  fi
  echo
  if [ "$failed" -ne 0 ]; then die "the worker host is not ready (see MISSING above)"; fi
  echo "The worker host is ready. Next: fill /etc/hmw/worker.env, register the worker on /admin/workers, then 'systemctl start hmw-worker'."
}

if [ "$CHECK_ONLY" -eq 1 ]; then check_all; exit 0; fi

need_root
[ -f /etc/os-release ] || die "no /etc/os-release: this script is for Ubuntu"
. /etc/os-release
case "${ID:-}${VERSION_ID:-}" in
  ubuntu2[24].04|ubuntu2[45].*) : ;;
  *) warn "tested on Ubuntu 22.04/24.04; ${PRETTY_NAME:-unknown OS} may need extra packages" ;;
esac

# ------------------------------------------------------------------- base packages
log "base packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg git unzip jq build-essential \
  libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 \
  libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2t64 libpango-1.0-0 2>/dev/null \
  || apt-get install -y --no-install-recommends \
  ca-certificates curl gnupg git unzip jq build-essential python3-venv libnss3 libatk1.0-0 libatk-bridge2.0-0 \
  libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2 libpango-1.0-0

# ------------------------------------------------------------------------- node
log "Node $NODE_MAJOR"
node_ok=0
if have node; then
  major="$(node -p 'process.versions.node.split(".")[0]')"
  minor="$(node -p 'process.versions.node.split(".")[1]')"
  if [ "$major" -gt "$NODE_MAJOR" ] || { [ "$major" -eq "$NODE_MAJOR" ] && [ "$minor" -ge "$NODE_MIN_MINOR" ]; }; then node_ok=1; fi
fi
if [ "$node_ok" -eq 0 ]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi
node --version | grep -Eq "^v${NODE_MAJOR}\.[0-9]+\." || warn "node $(node --version) is not $NODE_MAJOR.x; the DSH package needs >= $NODE_MAJOR.$NODE_MIN_MINOR"

# --------------------------------------------------------------------------- DSH
log "DeepSeek Harness CLI"
if have dsh && [ "$DSH_VERSION" = "latest" ]; then
  echo "dsh already installed: $(dsh --version 2>/dev/null | head -1)"
else
  # The allow-scripts list is the one the repository documents; without it the postinstall
  # steps of these packages are skipped and dsh cannot spawn agents.
  npm install -g "@deepseek-ai/dsh@${DSH_VERSION}" \
    --allow-scripts=@deepseek-ai/dsh-subprocess-local,koffi,node-pty,@google/genai,protobufjs
fi
have dsh || die "dsh is still missing after install"
dsh --version >/dev/null 2>&1 || warn "dsh --version failed; check the npm install output"

# --------------------------------------------------------------------- nuclei
log "nuclei"
if ! have nuclei || [ "$NUCLEI_VERSION" != "latest" ]; then
  arch="$(dpkg --print-architecture)"
  case "$arch" in amd64|arm64) : ;; *) die "unsupported architecture: $arch" ;; esac
  tag="$NUCLEI_VERSION"
  if [ "$tag" = "latest" ]; then
    tag="$(curl -fsSL https://api.github.com/repos/projectdiscovery/nuclei/releases/latest | jq -r '.tag_name // empty')"
    [ -n "$tag" ] || die "could not read the latest nuclei release; set NUCLEI_VERSION=vX.Y.Z"
  fi
  clean="${tag#v}"
  zip_name="nuclei_${clean}_linux_${arch}.zip"
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  url="https://github.com/projectdiscovery/nuclei/releases/download/${tag}/${zip_name}"
  echo "downloading $url"
  curl -fsSL "$url" -o "$tmp/$zip_name"
  if curl -fsSL "https://github.com/projectdiscovery/nuclei/releases/download/${tag}/nuclei_${clean}_checksums.txt" -o "$tmp/checksums.txt" 2>/dev/null; then
    ( cd "$tmp" && grep " ${zip_name}$" checksums.txt | sha256sum -c - )
  else
    warn "no checksums file for $tag; the download was not verified"
  fi
  unzip -q -o "$tmp/$zip_name" -d "$tmp"
  install -m 0755 "$tmp/nuclei" /usr/local/bin/nuclei
fi
have nuclei || die "nuclei is still missing after install"
nuclei -version 2>/dev/null | head -2 || true

# ------------------------------------------------------------- nuclei templates
log "nuclei templates"
if [ ! -d "$NUCLEI_TEMPLATES_DIR/.git" ]; then
  install -d "$NUCLEI_TEMPLATES_DIR"
  git clone --depth 1 https://github.com/projectdiscovery/nuclei-templates "$NUCLEI_TEMPLATES_DIR" \
    || die "could not clone nuclei-templates"
fi
chown -R "$HMW_USER:$HMW_USER" "$NUCLEI_TEMPLATES_DIR" 2>/dev/null || true

# ------------------------------------------------------- vulnerability feeds
# retire.js and (with a key) Wordfence for stack-intel.mjs; refreshed daily by the cron line
# in worker/README.md ("Known-vulnerability feeds").
log "vulnerability feeds"
install -d -o "$HMW_USER" -g "$HMW_USER" /var/lib/hmw/feeds
if [ -f "$HMW_REPO/scripts/update-scan-feeds.sh" ]; then
  sudo -u "$HMW_USER" bash "$HMW_REPO/scripts/update-scan-feeds.sh" || echo "feed update reported a failure; rerun it later"
fi

# --------------------------------------------------------------------- Chromium
if [ "$SKIP_CHROMIUM" != "1" ]; then
  log "Chromium"
  if chrome_usable; then
    echo "a working Chromium/Chrome is already installed: $(command -v chromium || command -v chromium-browser || command -v google-chrome)"
  else
    # Ubuntu 22.04/24.04 ship chromium only as a snap stub that cannot run on many servers, so
    # try it once and then install Google Chrome stable, which runs headless without a display.
    apt-get install -y --no-install-recommends chromium 2>/dev/null || true
    if ! chrome_usable; then
      warn "chromium is missing or a broken snap stub; installing Google Chrome stable"
      tmp_deb="$(mktemp -d)"
      if curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o "$tmp_deb/chrome.deb"; then
        apt-get install -y "$tmp_deb/chrome.deb" || warn "Google Chrome install failed"
      fi
      rm -rf "$tmp_deb"
    fi
  fi
else
  warn "SKIP_CHROMIUM=1: Chromium was not installed"
fi

# ------------------------------------------------------------------- Playwright
if [ "$SKIP_PLAYWRIGHT" != "1" ] && [ -f "$HMW_REPO/apps/web/package.json" ]; then
  log "Playwright browser dependencies"
  if [ -d "$HMW_REPO/apps/web/node_modules/playwright" ] || [ -d "$HMW_REPO/apps/web/node_modules/@playwright/test" ]; then
    ( cd "$HMW_REPO" && npx --no-install playwright install --with-deps chromium ) || warn "playwright install failed (non-fatal for the report pipeline; needed for browser automation)"
  else
    warn "apps/web/node_modules is absent; run 'npm install' in apps/web first, then 'npx playwright install --with-deps chromium'"
  fi
fi

# ------------------------------------------------------- worker user and layout
log "worker user and directories"
if ! id "$HMW_USER" >/dev/null 2>&1; then
  useradd --system --create-home --shell /usr/sbin/nologin "$HMW_USER"
fi
install -d -m 700 -o "$HMW_USER" -g "$HMW_USER" /etc/hmw
install -d -m 750 -o "$HMW_USER" -g "$HMW_USER" "$HMW_STATE"
install -d -m 750 -o "$HMW_USER" -g "$HMW_USER" "$HMW_STATE/worker-runs"
install -d -m 750 -o "$HMW_USER" -g "$HMW_USER" "$HMW_STATE/.dsh"
# The engine writes each scan under <repo>/scans/<runId>; a checkout cloned as root is not
# writable by the worker user, so the directory gets its own owner.
if [ -d "$HMW_REPO" ]; then
  install -d -m 750 -o "$HMW_USER" -g "$HMW_USER" "$HMW_REPO/scans"
fi


# ------------------------------------------------------------------ mitmproxy
# The worker starts one mitmdump per scan as the logging proxy (worker/egress-proxy.py): every
# request the agents send (probe.mjs, curl, nuclei through worker/bin/nuclei, raw sockets) lands in
# the run's request log. Without it the worker still scans, but the log only has probe.mjs rows.
log "mitmproxy (request-log proxy)"
if [ ! -x "$HMW_STATE/.venvs/mit/bin/mitmdump" ]; then
  install -d -m 750 -o "$HMW_USER" -g "$HMW_USER" "$HMW_STATE/.venvs"
  rm -rf "$HMW_STATE/.venvs/mit"
  # --without-pip also works when ensurepip/python3-venv is not installed; get-pip fills pip in.
  python3 -m venv --without-pip "$HMW_STATE/.venvs/mit" \
    || warn "venv creation failed; the request log stays on probe.mjs only"
  if [ -x "$HMW_STATE/.venvs/mit/bin/python" ] && [ ! -x "$HMW_STATE/.venvs/mit/bin/pip" ]; then
    if curl -fsSL --max-time 60 https://bootstrap.pypa.io/get-pip.py -o "$HMW_STATE/.venvs/get-pip.py"; then
      "$HMW_STATE/.venvs/mit/bin/python" "$HMW_STATE/.venvs/get-pip.py" --no-warn-script-location >/dev/null 2>&1 || true
    fi
    rm -f "$HMW_STATE/.venvs/get-pip.py"
  fi
  if [ -x "$HMW_STATE/.venvs/mit/bin/pip" ]; then
    "$HMW_STATE/.venvs/mit/bin/pip" install --quiet --upgrade pip >/dev/null 2>&1 || true
    "$HMW_STATE/.venvs/mit/bin/pip" install --quiet mitmproxy \
      || warn "mitmproxy install failed (the worker keeps scanning; the full request log stays off)"
  fi
  chown -R "$HMW_USER:$HMW_USER" "$HMW_STATE/.venvs"
fi
if [ -x "$HMW_STATE/.venvs/mit/bin/mitmdump" ]; then
  echo "mitmdump: $("$HMW_STATE/.venvs/mit/bin/mitmdump" --version 2>&1 | head -1)"
else
  warn "mitmdump missing: the request log falls back to probe.mjs only"
fi
if [ ! -f /etc/hmw/worker.env ]; then
  if [ -f "$HMW_REPO/deploy/worker.env.example" ]; then
    install -m 600 -o "$HMW_USER" -g "$HMW_USER" "$HMW_REPO/deploy/worker.env.example" /etc/hmw/worker.env
    warn "copied the template to /etc/hmw/worker.env: fill in the worker token, the URL and the keys"
  else
    warn "/etc/hmw/worker.env is missing and no template was found in the repo checkout"
  fi
fi
if [ -f "$HMW_REPO/deploy/hmw-worker.service" ]; then
  install -m 644 "$HMW_REPO/deploy/hmw-worker.service" /etc/systemd/system/hmw-worker.service
  if have systemctl; then
    systemctl daemon-reload
    log "service installed (not started)"
    if [ "${HMW_START_WORKER:-0}" = "1" ]; then
      systemctl enable --now hmw-worker
      systemctl --no-pager --lines 20 status hmw-worker || true
    fi
  else
    warn "no systemd in this environment: the unit file is installed but not enabled"
  fi
else
  warn "deploy/hmw-worker.service is missing in $HMW_REPO; nothing to install for systemd"
fi

check_all

cat <<EOF

Next steps
----------
1. Fill /etc/hmw/worker.env (worker token, HMW_WEB_URL, model, pricing file).
2. Put the model key in $HMW_STATE/.dsh/.credentials.yaml as DEEPSEEK_API_KEY and/or ORCAROUTER_API_KEY (mode 600).
3. Create the headless DSH profile in $HMW_STATE/.dsh/profiles/headless (see docs/LINUX-WORKER.md and docs/deepseek/ORCA-AGENTS-TEST.md); dsh --profile headless needs it.
4. Register this host on the portal: /admin/workers (name, token) and /admin/egress (source address in an ACTIVE pool).
5. Start it: systemctl enable --now hmw-worker
6. Watch it: journalctl -u hmw-worker -f
EOF
