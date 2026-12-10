"""mitmproxy addon: write one JSONL row per request the scan agents sent.

The worker starts one mitmdump per scan and points the agents' HTTP(S)_PROXY at it, so every
request they make - probe.mjs, curl, nuclei, a raw socket - is seen here. Rows use the same shape
as worker/request-log.mjs and probe.mjs so the portal can merge them into one request log.

Configured through the environment of the mitmdump process:
  HMW_PROXY_LOG         file to append the JSONL rows to (required)
  HMW_RUN_ID            run id stamped on every row
  HMW_PROXY_SKIP_HOSTS  comma separated hosts to ignore (our own LLM endpoint and portal)
"""

import json
import os
import time

from mitmproxy import http

LOG_FILE = os.environ.get("HMW_PROXY_LOG", "")
RUN_ID = os.environ.get("HMW_RUN_ID", "unknown")
SKIP_HOSTS = {
    host.strip().lower()
    for host in os.environ.get("HMW_PROXY_SKIP_HOSTS", "").split(",")
    if host.strip()
}


def _write(row: dict) -> None:
    if not LOG_FILE:
        return
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(row, separators=(",", ":")) + "\n")
    except Exception:
        # A full disk or a removed run directory must never take the scan down.
        pass


def _skipped(flow: http.HTTPFlow) -> bool:
    host = (flow.request.pretty_host or "").lower()
    if not host:
        return True
    if host in SKIP_HOSTS:
        return True
    return any(host.endswith("." + skip) for skip in SKIP_HOSTS)


def _row(flow: http.HTTPFlow, status: int, size: int, ms: int) -> dict:
    request = flow.request
    return {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(request.timestamp_start)) + "Z",
        "method": request.method,
        "scheme": request.scheme,
        "host": request.pretty_host,
        "path": (request.path.split("?")[0] or "/"),
        "status": int(status or 0),
        "bytes": int(size or 0),
        "ms": int(ms or 0),
        "ua": request.headers.get("user-agent", ""),
        "runId": RUN_ID,
    }


class RunRequestLog:
    def response(self, flow: http.HTTPFlow) -> None:
        if _skipped(flow):
            return
        response = flow.response
        status = response.status_code if response else 0
        try:
            size = len(response.raw_content) if response and response.raw_content else 0
        except Exception:
            size = 0
        try:
            end = response.timestamp_end if response and response.timestamp_end else time.time()
            ms = int(max(0.0, end - flow.request.timestamp_start) * 1000)
        except Exception:
            ms = 0
        _write(_row(flow, status, size, ms))

    def error(self, flow: http.HTTPFlow) -> None:
        # The connection failed before a response: still a request we are accountable for.
        if _skipped(flow):
            return
        _write(_row(flow, 0, 0, 0))


addons = [RunRequestLog()]
