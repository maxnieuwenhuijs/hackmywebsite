#!/usr/bin/env bash
# Give each worker instance its own egress IP on this host and run them as systemd instances.
#
#   sudo bash scripts/worker-egress-pool.sh setup     # IPs, users, routes, pools, instances
#   sudo bash scripts/worker-egress-pool.sh routes    # only the addresses/routes (used at boot)
#   sudo bash scripts/worker-egress-pool.sh verify    # show what is configured
#   sudo bash scripts/worker-egress-pool.sh teardown-instance <N>   # stop pool instance N
#
# Instance 1 is the existing main worker (user hmw, address 95.211.87.72, systemd hmw-worker) and is
# not touched. Instances 2..8 get their own address from /etc/hmw/pool-ips.conf, their own Linux
# user (hmw2..hmw8), their own policy routing table (so ALL their traffic, scans and heartbeats,
# leaves from that address), their own DSH home and run directory, and a systemd instance
# hmw-worker@N. The portal gets one EgressPool row per address and the Worker row of instance N points
# at its address, so the source the portal measures on the heartbeat matches the assigned one.
#
# The instances keep one run each (capabilities.maxConcurrentRuns=1): N instances, N IPs, N scans.
# PTR records for the new addresses must still be requested at LeaseWeb; they are not needed for the
# portal's egress check.
set -euo pipefail

REPO="${HMW_REPO:-/opt/hackmywebsite}"
ENVF="$REPO/deploy/.env.production"
IFACE="${HMW_POOL_IFACE:-eno1}"
GATEWAY="${HMW_POOL_GATEWAY:-95.211.87.126}"
PREFIX="${HMW_POOL_PREFIX:-26}"
POOL_GROUP="hmw-pool"
MAP_FILE="/etc/hmw/pool-ips.conf"
SYSTEMD_UNIT="/etc/systemd/system/hmw-worker@.service"
BOOT_UNIT="/etc/systemd/system/hmw-egress-pool.service"
MAIN_USER="hmw"
MAIN_HOME="/var/lib/hmw"

log() { echo "== $*"; }
warn() { echo "!! $*" >&2; }
die() { echo "error: $*" >&2; exit 1; }
need_root() { [ "$(id -u)" -eq 0 ] || die "run this with sudo"; }

[ -f "$ENVF" ] || die "no $ENVF"
DBURL="$(grep -E '^DATABASE_URL=' "$ENVF" | head -1 | cut -d= -f2- | tr -d '"')"
DBUSER="$(python3 -c "import sys,urllib.parse as u;print(u.urlparse(sys.argv[1]).username)" "$DBURL")"
DBPASS="$(python3 -c "import sys,urllib.parse as u;print(u.urlparse(sys.argv[1]).password)" "$DBURL")"
DBNAME="$(python3 -c "import sys,urllib.parse as u;print(u.urlparse(sys.argv[1]).path.lstrip('/'))" "$DBURL")"
PEPPER="$(grep -E '^WORKER_TOKEN_PEPPER=' "$ENVF" | head -1 | cut -d= -f2- | tr -d '"')"

sql() { docker exec deploy-db-1 mariadb -u"$DBUSER" -p"$DBPASS" "$DBNAME" -N -B -e "$1" </dev/null; }
run() { docker exec deploy-db-1 mariadb -u"$DBUSER" -p"$DBPASS" "$DBNAME" -e "$1" </dev/null; }
new_id() { python3 -c 'import uuid;print("c"+uuid.uuid4().hex[:24])'; }
new_token() { python3 -c 'import secrets;print("hmw_wk_"+secrets.token_urlsafe(32))'; }
token_hash() { python3 -c 'import hashlib,sys;print(hashlib.sha256((sys.argv[1]+":"+sys.argv[2]).encode()).hexdigest())' "$1" "$PEPPER"; }

default_map() {
  cat > "$MAP_FILE" <<'EOF'
# instance address          one line per worker instance; instance 1 is the main worker and is not listed
2 95.211.87.73
3 95.211.87.74
4 95.211.87.75
5 95.211.87.76
6 95.211.87.77
7 95.211.87.78
8 95.211.87.79
EOF
  chmod 600 "$MAP_FILE"
}

ensure_map() {
  install -d -m 700 /etc/hmw
  [ -f "$MAP_FILE" ] || default_map
}

pool_group() {
  getent group "$POOL_GROUP" >/dev/null || groupadd --system "$POOL_GROUP"
  usermod -aG "$POOL_GROUP" "$MAIN_USER" 2>/dev/null || true
}

shared_paths() {
  # The mitmproxy venv and the resolved nuclei templates must be readable for every worker user.
  chgrp -R "$POOL_GROUP" "$MAIN_HOME/.venvs" 2>/dev/null || true
  chmod -R g+rX "$MAIN_HOME/.venvs" 2>/dev/null || true
  chgrp "$POOL_GROUP" "$MAIN_HOME" 2>/dev/null || true
  chmod 750 "$MAIN_HOME"
  local templates
  templates="$(readlink -f "$MAIN_HOME/nuclei-templates" 2>/dev/null || true)"
  if [ -n "$templates" ] && [ -d "$templates" ]; then
    install -d -m 755 /opt/hmw
    if [ "$templates" != "/opt/hmw/nuclei-templates" ]; then
      rm -rf /opt/hmw/nuclei-templates
      cp -a "$templates" /opt/hmw/nuclei-templates
    fi
    chmod -R a+rX /opt/hmw/nuclei-templates
    echo "/opt/hmw/nuclei-templates"
  else
    echo ""
  fi
  # The scan directory is written by every user, one subdirectory per run.
  chgrp "$POOL_GROUP" "$REPO/scans" 2>/dev/null || true
  chmod 2770 "$REPO/scans" 2>/dev/null || true
}

ensure_user() {
  local i="$1" user="hmw$1" home="/var/lib/hmw$1"
  if ! id "$user" >/dev/null 2>&1; then
    useradd --system --home-dir "$home" --create-home --shell /usr/sbin/nologin "$user"
    log "user $user created"
  fi
  usermod -aG "$POOL_GROUP" "$user"
  install -d -m 750 -o "$user" -g "$user" "$home"
  install -d -m 750 -o "$user" -g "$user" "$home/worker-runs"
}

seed_dsh() {
  local i="$1" user="hmw$1" home="/var/lib/hmw$1"
  if [ -f "$home/.dsh/.credentials.yaml" ]; then return; fi
  install -d -m 700 -o "$user" -g "$user" "$home/.dsh"
  install -d -m 700 -o "$user" -g "$user" "$home/.dsh/profiles"
  install -m 600 -o "$user" -g "$user" "$MAIN_HOME/.dsh/.credentials.yaml" "$home/.dsh/.credentials.yaml"
  cp -a "$MAIN_HOME/.dsh/profiles/." "$home/.dsh/profiles/"
  chown -R "$user:$user" "$home/.dsh"
  chmod -R go-rwx "$home/.dsh"
  log "dsh home seeded for $user"
}

env_file_for() { echo "/etc/hmw/worker-$1.env"; }
worker_name() { echo "leaseweb-worker-$1"; }

write_env() {
  local i="$1" ip="$2" templates="$3"
  local user="hmw$1" home="/var/lib/hmw$1" env token
  env="$(env_file_for "$i")"
  if [ -f "$env" ] && grep -q '^HMW_WORKER_TOKEN=hmw_wk_' "$env"; then
    token="$(grep -E '^HMW_WORKER_TOKEN=' "$env" | head -1 | cut -d= -f2-)"
  else
    token="$(new_token)"
  fi
  sed -e "s|^HMW_WORKER_TOKEN=.*|HMW_WORKER_TOKEN=$token|" \
      -e "s|^HOME=.*|HOME=$home|" \
      -e "s|^DSH_HOME=.*|DSH_HOME=$home/.dsh|" \
      -e "s|^HMW_RUNS_DIR=.*|HMW_RUNS_DIR=$home/worker-runs|" \
      -e "s|^HMW_MITMDUMP=.*|HMW_MITMDUMP=$MAIN_HOME/.venvs/mit/bin/mitmdump|" \
      -e "s|^PATH=.*|PATH=/usr/local/bin:/usr/bin:/bin|" \
      /etc/hmw/worker.env > "$env"
  grep -q '^HMW_MITMDUMP=' "$env" || echo "HMW_MITMDUMP=$MAIN_HOME/.venvs/mit/bin/mitmdump" >> "$env"
  if [ -n "$templates" ]; then
    if grep -q '^HMW_NUCLEI_TEMPLATES=' "$env"; then
      sed -i "s|^HMW_NUCLEI_TEMPLATES=.*|HMW_NUCLEI_TEMPLATES=$templates|" "$env"
    else
      echo "HMW_NUCLEI_TEMPLATES=$templates" >> "$env"
    fi
  fi
  chown "$user:$user" "$env"
  chmod 600 "$env"
  echo "$token"
}

setup_routes() {
  local i ip table prio line
  local -a map_lines
  mapfile -t map_lines < <(grep -vE '^[[:space:]]*(#|$)' "$MAP_FILE")
  for line in "${map_lines[@]}"; do
    read -r i ip _ <<< "$line"
    if ! id "hmw$i" >/dev/null 2>&1; then
      warn "user hmw$i does not exist yet; instance $i skipped (run setup first)"
      continue
    fi
    ip link show "$IFACE" >/dev/null 2>&1 || die "interface $IFACE missing"
    if ! ip -4 addr show "$IFACE" | grep -q " $ip/"; then
      ip addr add "$ip/$PREFIX" dev "$IFACE" || { warn "could not add $ip"; continue; }
      log "address $ip added to $IFACE"
    fi
    # Only route an address the outside world really sees through us.
    if ! curl -fsS --max-time 10 --interface "$ip" https://api.ipify.org 2>/dev/null | grep -qx "$ip"; then
      warn "$ip is not usable for outbound traffic (LeaseWeb not routed yet?); instance $i skipped"
      continue
    fi
    table=$((300 + i))
    prio=$((300 + i))
    ip route replace default via "$GATEWAY" dev "$IFACE" src "$ip" onlink table "$table"
    if ! ip rule show | grep -q "uidrange .* lookup $table"; then
      ip rule add uidrange "$(id -u "hmw$i")-$(id -u "hmw$i")" lookup "$table" priority "$prio"
    fi
    log "route for hmw$i via $ip (table $table)"
  done
}

install_units() {
  cat > "$SYSTEMD_UNIT" <<'EOF'
[Unit]
Description=hackmywebsite.ai scan worker pool instance %i
After=network-online.target hmw-egress-pool.service
Wants=network-online.target
Requires=hmw-egress-pool.service

[Service]
Type=simple
User=hmw%i
Group=hmw%i
SupplementaryGroups=hmw-pool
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
ReadWritePaths=/var/lib/hmw%i /opt/hackmywebsite
LimitNOFILE=65536
MemoryMax=12G
TasksMax=1024

[Install]
WantedBy=multi-user.target
EOF
  cat > "$BOOT_UNIT" <<EOF
[Unit]
Description=hackmywebsite.ai worker egress addresses and routes
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/bash $REPO/scripts/worker-egress-pool.sh routes
ExecStop=/bin/true

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable hmw-egress-pool >/dev/null 2>&1 || true
}

register_worker() {
  local i="$1" ip="$2" token="$3"
  local name; name="$(worker_name "$i")"
  local exists; exists="$(sql "select count(*) from Worker where name='$name';")"
  if [ "$exists" = "0" ]; then
    run "insert into Worker (id,name,tokenHash,status,version,capabilities,egressIp,egressRange) values ('$(new_id)','$name','$(token_hash "$token")','OFFLINE','worker-service-0.5','{\"maxConcurrentRuns\":1}','$ip','$ip/32');"
    log "worker row $name created for $ip"
  else
    run "update Worker set egressIp='$ip', egressRange='$ip/32' where name='$name';"
    log "worker row $name points at $ip"
  fi
  if [ "$(sql "select count(*) from EgressPool where cidr='$ip/32';")" = "0" ]; then
    run "insert into EgressPool (id,cidr,region,provider,status,ptr,notes) values ('$(new_id)','$ip/32','Amsterdam','LeaseWeb Netherlands B.V.','ACTIVE','scan0$i.hackmywebsite.ai','Pool address for worker instance $i; PTR scan0$i.hackmywebsite.ai');"
    log "egress pool $ip/32 created"
  fi
}

migrate_idle() {
  local i="$1"
  local name active
  name="$(worker_name "$i")"
  active="$(sql "select count(*) from Run r join Worker w on w.id=r.workerId where w.name='$name' and r.status in ('RUNNING','REPORTING');")"
  if [ "$active" != "0" ]; then
    warn "$name is running a scan; after it finishes run: tmux kill-session -t hmw-worker-$i; systemctl enable --now hmw-worker@$i"
    return
  fi
  tmux kill-session -t "hmw-worker-$i" 2>/dev/null || true
  systemctl enable --now "hmw-worker@$i" >/dev/null
  log "systemd instance hmw-worker@$i started (user hmw$i)"
}

setup() {
  need_root
  ensure_map
  pool_group
  local templates; templates="$(shared_paths)"
  local created=()
  local i ip token line
  local -a map_lines
  mapfile -t map_lines < <(grep -vE '^[[:space:]]*(#|$)' "$MAP_FILE")
  for line in "${map_lines[@]}"; do
    read -r i ip _ <<< "$line"
    ensure_user "$i"
    seed_dsh "$i"
    token="$(write_env "$i" "$ip" "$templates")"
    register_worker "$i" "$ip" "$token"
    created+=("$i:$ip")
  done
  setup_routes
  install_units
  systemctl enable --now hmw-egress-pool >/dev/null 2>&1 || systemctl restart hmw-egress-pool
  for pair in "${created[@]}"; do
    migrate_idle "${pair%%:*}"
  done
  verify
  echo
  log "PTR: scan0N.hackmywebsite.ai for 95.211.87.(71+N) (set at LeaseWeb, checked 2026-12-14; not needed by the portal)."
}

routes_only() {
  need_root
  ensure_map
  setup_routes
}

verify() {
  log "addresses"
  ip -4 -br addr show "$IFACE"
  log "policy rules"
  ip rule show
  log "per user egress"
  local i ip line
  local -a map_lines
  mapfile -t map_lines < <(grep -vE '^[[:space:]]*(#|$)' "$MAP_FILE")
  for line in "${map_lines[@]}"; do
    read -r i ip _ <<< "$line"
    if id "hmw$i" >/dev/null 2>&1; then
      printf 'hmw%s -> ' "$i"
      runuser -u "hmw$i" -- curl -fsS --max-time 10 https://api.ipify.org 2>/dev/null || echo "(no answer)"
      echo "    expected $ip"
    fi
  done
  log "workers"
  sql "select name,status,egressIp,egressRange,timestampdiff(second,lastSeenAt,now()) from Worker order by name;"
  log "instances"
  systemctl list-units --type=service --no-pager 'hmw-worker@*' 2>/dev/null | head -15 || true
}

case "${1:-}" in
  setup) setup ;;
  routes) routes_only ;;
  verify) verify ;;
  teardown-instance)
    need_root
    N="${2:?usage: teardown-instance <N>}"
    systemctl disable --now "hmw-worker@$N" >/dev/null 2>&1 || true
    run "update Worker set status='OFFLINE' where name='$(worker_name "$N")';" || true
    echo "instance $N stopped"
    ;;
  *) sed -n '2,20p' "$0"; exit 2 ;;
esac
