#!/usr/bin/env bash
# Worker pool: run N worker instances on this host.
#
#   sudo bash scripts/worker-pool.sh scale 4          # systemd instances 2..4 (and down to N)
#   bash scripts/worker-pool.sh scale 4 --tmux        # without sudo: tmux sessions instead
#   bash scripts/worker-pool.sh status
#
# Each instance is a normal worker with its own portal row (leaseweb-worker-<n>), its own token,
# its own /etc/hmw/worker-<n>.env and its own run directory, so the portal hands it one scan and the
# scans run side by side. Instance 1 is the main systemd service (hmw-worker, /etc/hmw/worker.env)
# and is left alone. All instances share the repository, the DSH home, the scan address and the
# egress route; the portal limits runs per worker row (capabilities.maxConcurrentRuns, here 1).
#
# Start with 2 to 4 on this host. Above ~8 the single scan address and the model provider limits
# become the bottleneck, not the hardware. See docs/OPS-CAPACITY.md.
set -euo pipefail

REPO="${HMW_REPO:-/opt/hackmywebsite}"
ENVF="$REPO/deploy/.env.production"
MODE=""
COMMAND="${1:-status}"
N="${2:-}"

log() { echo "$*"; }
die() { echo "error: $*" >&2; exit 1; }

[ -f "$ENVF" ] || die "no $ENVF (set HMW_REPO)"
DBURL="$(grep -E '^DATABASE_URL=' "$ENVF" | head -1 | cut -d= -f2- | tr -d '"')"
DBUSER="$(python3 -c "import sys,urllib.parse as u;print(u.urlparse(sys.argv[1]).username)" "$DBURL")"
DBPASS="$(python3 -c "import sys,urllib.parse as u;print(u.urlparse(sys.argv[1]).password)" "$DBURL")"
DBNAME="$(python3 -c "import sys,urllib.parse as u;print(u.urlparse(sys.argv[1]).path.lstrip('/'))" "$DBURL")"
PEPPER="$(grep -E '^WORKER_TOKEN_PEPPER=' "$ENVF" | head -1 | cut -d= -f2- | tr -d '"')"
[ -n "$PEPPER" ] || die "WORKER_TOKEN_PEPPER missing from $ENVF"

sql() { docker exec -i deploy-db-1 mariadb -u"$DBUSER" -p"$DBPASS" "$DBNAME" -N -B -e "$1"; }
run() { docker exec -i deploy-db-1 mariadb -u"$DBUSER" -p"$DBPASS" "$DBNAME" -e "$1"; }

primary_egress_ip="$(sql "select egressIp from Worker where name='leaseweb-worker';")"
primary_egress_range="$(sql "select egressRange from Worker where name='leaseweb-worker';")"
[ -n "$primary_egress_ip" ] || die "the primary worker has no egress address"

instance_dir() { echo "/var/lib/hmw/worker-runs-$1"; }
instance_env() { echo "/etc/hmw/worker-$1.env"; }
instance_name() { echo "leaseweb-worker-$1"; }
instance_log() { echo "/home/hmw/hmw-worker-$1.log"; }

ensure_instance() {
  local i="$1"
  local name env rundir exists token hash wid
  name="$(instance_name "$i")"
  env="$(instance_env "$i")"
  rundir="$(instance_dir "$i")"
  exists="$(sql "select count(*) from Worker where name='$name';")"
  if [ "$exists" = "0" ] || [ ! -f "$env" ]; then
    # A row without an env file cannot recover its token (only the hash is stored), so it gets a new
    # token and the row is updated: the old token is dead from that moment.
    token="$(python3 -c 'import secrets;print("hmw_wk_"+secrets.token_urlsafe(32))')"
    hash="$(python3 -c 'import hashlib,sys;print(hashlib.sha256((sys.argv[1]+":"+sys.argv[2]).encode()).hexdigest())' "$token" "$PEPPER")"
    if [ "$exists" = "0" ]; then
      wid="c$(python3 -c 'import uuid;print(uuid.uuid4().hex[:24])')"
      run "insert into Worker (id,name,tokenHash,status,version,capabilities,egressIp,egressRange) values ('$wid','$name','$hash','OFFLINE','worker-service-0.5','{\"maxConcurrentRuns\":1}','$primary_egress_ip','$primary_egress_range');"
      log "registered $name"
    else
      run "update Worker set tokenHash='$hash' where name='$name';"
      log "new token for $name (its env file was missing)"
    fi
    install -d -m 750 "$rundir"
    sed -e "s|^HMW_WORKER_TOKEN=.*|HMW_WORKER_TOKEN=$token|" \
        -e "s|^HMW_RUNS_DIR=.*|HMW_RUNS_DIR=$rundir|" \
        "/etc/hmw/worker.env" > "$env"
    chmod 600 "$env"
    log "wrote $env"
  fi
  install -d -m 750 "$rundir"
}

tmux_runner() {
  local i="$1"
  cat > "/home/hmw/run-worker-$i.sh" <<EOF
#!/usr/bin/env bash
set -a
source "$(instance_env "$i")"
set +a
cd "$REPO"
exec node worker/worker.mjs >> "$(instance_log "$i")" 2>&1
EOF
  chmod 750 "/home/hmw/run-worker-$i.sh"
}

start_tmux() {
  local i="$1"
  tmux_runner "$i"
  if tmux has-session -t "hmw-worker-$i" 2>/dev/null; then
    log "tmux hmw-worker-$i already running"
  else
    tmux new-session -d -s "hmw-worker-$i" "bash /home/hmw/run-worker-$i.sh"
    log "started tmux hmw-worker-$i"
  fi
}

systemd_unit() {
  cat > /etc/systemd/system/hmw-worker@.service <<'EOF'
[Unit]
Description=hackmywebsite.ai scan worker (pool instance %i)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=hmw
Group=hmw
WorkingDirectory=/opt/hackmywebsite
EnvironmentFile=/etc/hmw/worker-%i.env
ExecStart=/usr/bin/node worker/worker.mjs
Restart=always
RestartSec=5
KillMode=mixed
TimeoutStopSec=30
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=/var/lib/hmw /opt/hackmywebsite
LimitNOFILE=65536
MemoryMax=12G
TasksMax=1024

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  log "installed /etc/systemd/system/hmw-worker@.service"
}

stop_tmux() { tmux kill-session -t "hmw-worker-$1" 2>/dev/null || true; }

scale_up() {
  local n="$1" i
  [ "$n" -ge 2 ] || die "N must be at least 2 (instance 1 is the main service)"
  [ "$n" -le 16 ] || die "N above 16 is not sensible with one scan address"
  for i in $(seq 2 "$n"); do ensure_instance "$i"; done
  if [ "$MODE" = "systemd" ]; then
    [ "$(id -u)" -eq 0 ] || die "systemd mode needs root: sudo bash scripts/worker-pool.sh scale $n"
    systemd_unit
    for i in $(seq 2 "$n"); do
      chown hmw:hmw "$(instance_env "$i")" 2>/dev/null || true
      systemctl enable --now "hmw-worker@$i" >/dev/null
      stop_tmux "$i"
      log "systemd hmw-worker@$i enabled and started"
    done
  else
    for i in $(seq 2 "$n"); do start_tmux "$i"; done
  fi
}

scale_down() {
  local n="$1" max i
  max="$(sql "select count(*) from Worker where name like 'leaseweb-worker-%';" 2>/dev/null || echo 0)"
  i=2
  while [ "$i" -le 16 ]; do
    if [ "$i" -gt "$n" ]; then
      stop_tmux "$i"
      if [ "$(id -u)" -eq 0 ]; then systemctl disable --now "hmw-worker@$i" >/dev/null 2>&1 || true; fi
      run "update Worker set status='OFFLINE' where name='$(instance_name "$i")';" 2>/dev/null || true
    fi
    i=$((i + 1))
  done
  log "instances above $n stopped"
}

status() {
  log "--- worker rows ---"
  sql "select name,status,egressIp,timestampdiff(second,lastSeenAt,now()) from Worker order by name;"
  log "--- tmux ---"
  tmux ls 2>/dev/null || echo "(no tmux sessions)"
  log "--- systemd pool ---"
  systemctl list-units --type=service --no-pager 'hmw-worker@*' 2>/dev/null | head -12 || true
  log "--- runs ---"
  sql "select host,status,workerId from Run where status in ('QUEUED','RUNNING','REPORTING') order by queuedAt;"
}

case "$COMMAND" in
  scale)
    [ -n "$N" ] || die "usage: worker-pool.sh scale <N> [--tmux]"
    [ "$(id -u)" -eq 0 ] && MODE="systemd" || MODE="tmux"
    [ "${3:-}" = "--tmux" ] && MODE="tmux"
    current="$(sql "select count(*) from Worker where name='leaseweb-worker';")"
    [ "$current" -ge 1 ] || die "primary worker missing; is the portal database reachable?"
    scale_up "$N"
    scale_down "$N"
    status
    ;;
  status) status ;;
  *) sed -n '2,18p' "$0"; exit 2 ;;
esac
