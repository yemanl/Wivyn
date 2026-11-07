# Multi-platform Node/toolchain pin; Docker selects the daemon's native architecture.
FROM node:22.22.3-bookworm@sha256:2d178f2785b96dfbf62a416ca2e40f50e30150b4ff3320d706f0d96e90600eb3
RUN apt-get update && apt-get install -y --no-install-recommends \
    xvfb xauth libgtk-3-0 libnss3 libasound2 libgbm1 libdrm2 \
    libx11-xcb1 libxcomposite1 libxdamage1 libxrandr2 libxfixes3 \
    libatk-bridge2.0-0 libatspi2.0-0 libcups2 libxkbcommon0 \
    fonts-liberation fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@10.6.0
WORKDIR /work
RUN chown node:node /work
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/desktop/package.json apps/desktop/
COPY --chown=node:node apps/heartwood/package.json apps/heartwood/
COPY --chown=node:node apps/pergola/package.json apps/pergola/
COPY --chown=node:node packages/accord/package.json packages/accord/
COPY --chown=node:node packages/vine/package.json packages/vine/
USER node
ENV CI=1 WIVYN_E2E_SANDBOX=1
RUN pnpm install --frozen-lockfile && ELECTRON_GET_USE_PROXY=1 pnpm exec install-electron
COPY --chown=node:node . .
CMD ["xvfb-run", "-a", "--server-args=-screen 0 1280x900x24 -nolisten tcp", "pnpm", "e2e:desktop"]
