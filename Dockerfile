FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3 python3-venv \
    && python3 -m venv /opt/yt-dlp \
    && /opt/yt-dlp/bin/pip install --no-cache-dir 'yt-dlp[default]==2026.12.6' \
    && rm -rf /var/lib/apt/lists/*

ENV PATH="/opt/yt-dlp/bin:$PATH" PORT=3000 HOST=0.0.0.0
WORKDIR /app
COPY server.mjs ./
COPY lib ./lib
COPY public ./public
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]
