FROM node:24-bookworm-slim

# Pinned upstream snapshot with the YouTube extraction fixes after 2026.12.06.
ARG YT_DLP_REVISION=8a9aca7067428e6f51179854f51da86d2c8dfab9
ARG YT_DLP_SHA256=d379fef98e13941177d8925b6e604e96ba4912aab49397b3a3ed5239e8f3a335
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3 python3-venv \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir "yt-dlp[default] @ https://codeload.github.com/yt-dlp/yt-dlp/tar.gz/${YT_DLP_REVISION}#sha256=${YT_DLP_SHA256}" \
    && rm -rf /var/lib/apt/lists/*

ENV PATH="/opt/yt-dlp/bin:$PATH" PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY server.mjs ./
COPY lib ./lib
COPY public ./public
COPY scripts/render-yt-probe.mjs ./
USER node
EXPOSE 3000
CMD ["node", "--import", "./render-yt-probe.mjs", "server.mjs"]
