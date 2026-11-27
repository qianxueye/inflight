#!/usr/bin/env bash
# Installs inflight's user services on the home server. Root steps (linger, binding :443) are in deploy/root.sh.
set -euo pipefail
mkdir -p ~/.config/systemd/user
cp -f "$(dirname "$0")"/systemd/*.service ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now inflight-web.service inflight-tunnel.service inflight-caddy.service
systemctl --user --no-pager status inflight-web.service inflight-tunnel.service inflight-caddy.service | grep -E "●|Active:"
