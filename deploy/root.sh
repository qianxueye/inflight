#!/usr/bin/env bash
# The root half of the install: keep user services running without a login, hand :5199 on the tailnet address from
# tailscale serve to the user's Caddy, and let tailnet traffic through the firewall to it.
set -euo pipefail
USER_NAME="${1:?user}"
loginctl enable-linger "$USER_NAME"
tailscale serve --https=5199 off || true
ufw allow in on tailscale0 to any port 5199 proto tcp
