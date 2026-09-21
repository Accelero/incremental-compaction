FROM oven/bun:1.4.2@sha256:9114c058aeae42162ee16dd5084b95fe9473970bb6bcb5b232ab1630f0546895 AS bun
FROM library/node:26.9.0-bookworm-slim@sha256:582460f614631b59b824ac6020533b9bf339c7fdf3a6d7db31abb6b4065f0212
ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.revision=$SOURCE_REVISION
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update && apt-get install -y --no-install-recommends git python3 bash ca-certificates ripgrep && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/pi
COPY package.json bun.lock ./
COPY shared ./shared
COPY pi-plugins ./pi-plugins
RUN bun install --frozen-lockfile
COPY runner ./runner
ENV PATH="/opt/pi/node_modules/.bin:${PATH}" \
    PI_TASK_WORKSPACE=/workspace \
    PI_TASK_OUTPUT_DIR=/output \
    PI_OFFLINE=1
USER node
ENTRYPOINT ["bun", "/opt/pi/runner/src/task.ts"]
