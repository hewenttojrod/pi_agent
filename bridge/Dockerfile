# pi_agent bridge — pi RPC <-> HTTP/SSE translator (7th pvrd service).
#
# Runtime parity with the host: pi needs Node >= 22.19 (base image) and some
# extensions spawn python3 (multi-model-runner's lm-lock, etc.), so we add it.
# The agent tree (~/.pi) and project working dirs come in as docker volumes —
# never baked into the image.
FROM node:22-slim

# tini = minimal init (PID 1) so it reaps orphaned/zombie children — without an
# init, children that die in the container become zombies until the container
# exits (P5.3, 24h leak fix). Installed alongside python3 (some extensions spawn it).
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
# The bridge code is bind-mounted at runtime (docker-compose.yaml mounts
# ../modules/pi_agent/bridge:/app), so host edits are picked up LIVE — the same
# as the api/ui containers. The bridge is zero-dependency (Node builtins only),
# so no node_modules / npm install is needed. No COPY here: the source tree is
# the single source of truth (per the pvrd "host is source of truth" rule).

# Mount ~/.pi at the SAME absolute path inside the container as the host user
# would see it ($HOME/.pi; the image runs as root → mount to /root/.pi) so the
# run-lock file (~/.pi/agent/locks/lmstudio-run.lock) is the same file on host
# and container — the bridge must share the host's LM Studio lock, not a
# private one.
# PI_BIN is intentionally unset: session.mjs resolves it from $HOME at
# runtime (default ~/.pi/agent/bin/pi).
ENV PI_BRIDGE_HOST=0.0.0.0 \
    PI_BRIDGE_PORT=8080

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# tini as init (PID 1) reaps zombies; `--` separates tini's args from the command.
CMD ["tini", "--", "node", "server.mjs"]
