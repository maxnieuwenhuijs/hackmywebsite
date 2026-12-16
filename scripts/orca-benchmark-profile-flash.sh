#!/usr/bin/env bash
set -euo pipefail
cd /opt/hackmywebsite
cp ~/.dsh/profiles/headless/cordis.patch.yml ~/.dsh/profiles/headless/cordis.patch.yml.bench-backup
sed 's|^    model: orca/orcacyber-ultra-1.0$|    model: orca/orcacyber-flash-1214|' \
  docs/deepseek/headless-orca.cordis.patch.yml > ~/.dsh/profiles/headless/cordis.patch.yml
tail -4 ~/.dsh/profiles/headless/cordis.patch.yml
