FROM node:22-bookworm

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl gnupg \
    && mkdir -p /etc/apt/keyrings \
    && curl -fsSL https://packages.microsoft.com/keys/microsoft.asc \
        | gpg --dearmor -o /etc/apt/keyrings/microsoft.gpg \
    && echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/microsoft.gpg] https://packages.microsoft.com/repos/azure-cli/ bookworm main" \
        > /etc/apt/sources.list.d/azure-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends azure-cli \
    && npm install --global @anthropic-ai/claude-code@2.1.326 cc-connect@1.5.2 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

COPY --chown=node:node start-cc-connect /usr/local/bin/start-cc-connect
COPY claude-policy.md /etc/claude-code/CLAUDE.md
COPY --chown=node:node .github/skills/azure-support-ticket /workspace/.github/skills/azure-support-ticket
RUN chmod 755 /usr/local/bin/start-cc-connect \
    && mkdir -p /workspace \
    && chown node:node /workspace

ENV HOME=/home/node \
    AZURE_CONFIG_DIR=/home/node/.azure \
    CLAUDE_CODE_ENABLE_TELEMETRY=1 \
    OTEL_METRICS_EXPORTER=otlp \
    OTEL_LOGS_EXPORTER=none \
    OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf \
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT=http://localhost:4318/v1/metrics \
    OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative \
    OTEL_METRICS_INCLUDE_SESSION_ID=true \
    OTEL_METRICS_INCLUDE_ACCOUNT_UUID=false

USER node
RUN az extension add --name support --only-show-errors
WORKDIR /workspace
CMD ["/usr/local/bin/start-cc-connect"]
