#!/usr/bin/env bash
# The root half of the install: keep user services running without a login, and have tailscaled pass the tailnet's
# :5199 straight through as TCP to inflight's Caddy on 127.0.0.1:5443, which holds the domain's certificate.
set -euo pipefail
USER_NAME="${1:?user}"
loginctl enable-linger "$USER_NAME"
tailscale serve --https=5199 off 2>/dev/null || true
tailscale serve --bg --tcp=5199 tcp://127.0.0.1:5443
