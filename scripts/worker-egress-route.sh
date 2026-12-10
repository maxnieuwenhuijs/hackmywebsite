#!/usr/bin/env bash
# Route the worker user's outbound traffic through the scan address, never through the website
# address. Run as root on the worker host (policy routing needs privileges):
#
#   sudo bash scripts/worker-egress-route.sh apply            # set it up and verify
#   sudo bash scripts/worker-egress-route.sh verify           # check the observed egress address
#   sudo bash scripts/worker-egress-route.sh revert           # remove the uid rule again
#   sudo bash scripts/worker-egress-route.sh install-service  # keep it across reboots
#
# Defaults for this host: interface eno1, scan address 95.211.87.72/26, scan gateway
# 95.211.87.126, worker user hmw (uid 1000). Override with HMW_SCAN_IP, HMW_SCAN_GATEWAY,
# HMW_SCAN_IFACE, HMW_WORKER_USER.
#
# How it works: a dedicated routing table (100) has a default route via the scan gateway with the
# scan address as its source, and a uid rule sends the worker user's traffic to that table. The
# website's own traffic (root, docker, caddy) keeps the default route and the website address.
set -euo pipefail

IFACE="${HMW_SCAN_IFACE:-eno1}"
SCAN_IP="${HMW_SCAN_IP:-95.211.87.72}"
GATEWAY="${HMW_SCAN_GATEWAY:-95.211.87.126}"
WORKER_USER="${HMW_WORKER_USER:-hmw}"
TABLE="${HMW_SCAN_ROUTE_TABLE:-100}"
RULE_PRIORITY="${HMW_SCAN_RULE_PRIORITY:-100}"
SERVICE=/etc/systemd/system/hmw-egress-route.service
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"

die() { echo "error: $*" >&2; exit 1; }
need_root() { [ "$(id -u)" -eq 0 ] || die "run this with sudo"; }
worker_uid() { id -u "$WORKER_USER" 2>/dev/null || die "user $WORKER_USER does not exist"; }

apply() {
  need_root
  local uid; uid="$(worker_uid)"
  ip link show "$IFACE" >/dev/null 2>&1 || die "interface $IFACE does not exist"
  ip -4 addr show "$IFACE" | grep -q " $SCAN_IP/" || die "$SCAN_IP is not configured on $IFACE"

  ip route replace default via "$GATEWAY" dev "$IFACE" src "$SCAN_IP" onlink table "$TABLE"
  ip rule show | grep -q "uidrange $uid-$uid lookup $TABLE" \
    || ip rule add uidrange "$uid-$uid" lookup "$TABLE" priority "$RULE_PRIORITY"
  echo "routing table $TABLE: $(ip route show table "$TABLE" | tr '\n' ' ')"
  echo "rule: $(ip rule show | grep "uidrange $uid-$uid")"
  verify
}

verify() {
  local uid; uid="$(worker_uid)"
  local decision; decision="$(ip route get 1.1.1.1 uid "$uid" 2>&1 | head -1)"
  echo "route decision for uid $uid: $decision"
  echo "$decision" | grep -q "src $SCAN_IP" || die "the worker's traffic does not use source $SCAN_IP"
  local observed=""
  observed="$(runuser -u "$WORKER_USER" -- curl -fsS --max-time 20 https://api.ipify.org 2>/dev/null || true)"
  echo "observed egress address as $WORKER_USER: ${observed:-<no answer>}"
  [ "$observed" = "$SCAN_IP" ] || die "the worker leaves from '${observed:-<none>}', expected $SCAN_IP"
  echo "OK: the worker scans from $SCAN_IP"
}

revert() {
  need_root
  local uid; uid="$(worker_uid)"
  while ip rule show | grep -q "uidrange $uid-$uid lookup $TABLE"; do
    ip rule del uidrange "$uid-$uid" lookup "$TABLE" priority "$RULE_PRIORITY" 2>/dev/null \
      || ip rule del uidrange "$uid-$uid" lookup "$TABLE" 2>/dev/null || break
  done
  ip route flush table "$TABLE" 2>/dev/null || true
  echo "removed the uid rule and flushed table $TABLE"
}

install_service() {
  need_root
  cat > "$SERVICE" <<EOF
[Unit]
Description=Worker egress route (scan traffic from the scan address)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
Environment=HMW_SCAN_IFACE=$IFACE HMW_SCAN_IP=$SCAN_IP HMW_SCAN_GATEWAY=$GATEWAY HMW_WORKER_USER=$WORKER_USER
ExecStart=/bin/bash $SELF apply-routes
ExecStop=/bin/bash $SELF revert

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable --now hmw-egress-route
  echo "service hmw-egress-route installed and started"
}

# apply-routes: the routes only (no worker restart, used by the unit at boot)
apply_routes() {
  need_root
  local uid; uid="$(worker_uid)"
  ip route replace default via "$GATEWAY" dev "$IFACE" src "$SCAN_IP" onlink table "$TABLE"
  ip rule show | grep -q "uidrange $uid-$uid lookup $TABLE" \
    || ip rule add uidrange "$uid-$uid" lookup "$TABLE" priority "$RULE_PRIORITY"
}

case "${1:-}" in
  apply) apply ;;
  verify) verify ;;
  revert) revert ;;
  install-service) install_service ;;
  apply-routes) apply_routes ;;
  *) sed -n '2,18p' "$0"; exit 2 ;;
esac
