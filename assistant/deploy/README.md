# Alcor 7×24 Linux Hub + Outbound Thin Device Node Deployment

This directory provides production templates for running **Alcor Hub** continuously on a Linux host (VPS / home server / Raspberry Pi) while connecting one or more macOS / Linux workstations as **outbound thin device nodes (`alcor-node`)** over LAN, Tailscale, or HTTPS reverse proxy.

## Architecture Overview

- **Linux Hub (`assistant/src/main.ts`)**:
  - Hosts the HTTP API, UI WebSocket (`/ws`), and outbound device-node WebSocket (`/ws/node`).
  - Persists SQLite state, memory vault, and task queues 24/7.
  - On non-macOS hosts (unless `ASSISTANT_PIM_BACKEND=memory`), automatically routes Calendar & Reminders tools via `HubPimBackend` to any online macOS `alcor-node` (returning a clear offline error when no Mac node is connected).
  - Queues remote coding tasks targeting an offline node in `waiting_for_device` (`sessions.status = "paused"`) and auto-drains them when the node reconnects.
- **Thin Device Node (`bun run node`)**:
  - Opens an **outbound** WebSocket to `wss://<hub-host>/ws/node` (no inbound ports or NAT hole-punching required on your Mac/workstation).
  - Authenticates with a per-node bearer token issued by the Hub (`POST /api/nodes/pair`).
  - Probes local ACP coding agents (`agy`, `claude_code`, `codex`, `opencode`, `pi`) and, on macOS, exposes Calendar & Reminders access via `MacOSPimBackend`.

## 1. Deploy the 7×24 Linux Hub (`systemd`)

1. Install [Bun](https://bun.sh) and clone the repository to `/opt/alcor` (or adjust paths in the unit file).
2. Create an environment file `/etc/alcor/hub.env` (`chmod 600 /etc/alcor/hub.env`) with your configuration:
   ```bash
   ASSISTANT_HOST=127.0.0.1
   ASSISTANT_PORT=3789
   ASSISTANT_DATA_DIR=/var/lib/alcor
   ASSISTANT_API_TOKEN=REPLACE_WITH_STRONG_HUB_API_TOKEN
   OPENAI_API_KEY=REPLACE_WITH_PROVIDER_KEY
   ```
   > Expose the Hub via Tailscale Serve, Caddy, or Nginx TLS reverse proxy (forwarding WebSockets for both `/ws` and `/ws/node`). Avoid binding unencrypted HTTP directly to `0.0.0.0` on the public internet.
3. Install and start the `systemd` service:
   ```bash
   sudo cp assistant/deploy/linux-hub/alcor-hub.service /etc/systemd/system/alcor-hub.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now alcor-hub.service
   sudo journalctl -u alcor-hub.service -f
   ```

## 2. Pair a Remote Device Node

Request a per-node token from the Hub (returned **once**; the Hub stores only a salted SHA-256 hash):

```bash
curl -fsS -X POST "https://hub.example.ts.net/api/nodes/pair" \
  -H "Authorization: Bearer ${ASSISTANT_API_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"nodeId":"mac-studio","label":"Mac Studio"}'
```

Inspect connected nodes and waiting tasks at any time:

```bash
curl -fsS "https://hub.example.ts.net/api/nodes" \
  -H "Authorization: Bearer ${ASSISTANT_API_TOKEN}"
```

To revoke a compromised or decommissioned node (immediately closes any live WebSocket and blocks reconnect):

```bash
curl -fsS -X POST "https://hub.example.ts.net/api/nodes/mac-studio/revoke" \
  -H "Authorization: Bearer ${ASSISTANT_API_TOKEN}"
```

## 3. Run the Thin Device Node on macOS (`launchd`)

1. Copy `assistant/deploy/macos-node/com.alcor.node.plist.example` to `~/Library/LaunchAgents/com.alcor.node.plist`.
2. Replace the placeholder paths, `ALCOR_HUB_URL`, `ALCOR_NODE_ID`, `ALCOR_NODE_LABEL`, `ALCOR_NODE_WORKSPACE`, and `ALCOR_NODE_TOKEN` (`chmod 600 ~/Library/LaunchAgents/com.alcor.node.plist`).
3. Load the agent:
   ```bash
   launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.alcor.node.plist
   launchctl kickstart -k "gui/$(id -u)/com.alcor.node"
   ```
4. For manual testing in a terminal:
   ```bash
   cd assistant
   bun run node \
     --hub https://hub.example.ts.net \
     --node-id mac-studio \
     --label "Mac Studio" \
     --token "$ALCOR_NODE_TOKEN" \
     --workspace "$HOME/Projects"
   ```
