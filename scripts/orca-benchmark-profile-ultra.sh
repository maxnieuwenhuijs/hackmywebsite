#!/usr/bin/env bash
set -euo pipefail
cd /opt/hackmywebsite
cp ~/.dsh/profiles/headless/cordis.patch.yml ~/.dsh/profiles/headless/cordis.patch.yml.bench-backup 2>/dev/null || true
sed 's|^    model: orca/orcacyber-flash-1214$|    model: orca/orcacyber-ultra-1.0|' \
  docs/deepseek/headless-orca.cordis.patch.yml > ~/.dsh/profiles/headless/cordis.patch.yml
tail -5 ~/.dsh/profiles/headless/cordis.patch.yml
