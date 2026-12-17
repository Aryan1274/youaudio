FROM node:22-slim

# Install Python, git, yt-dlp[default], and bgutil-ytdlp-pot-provider plugin
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-pip \
    git \
    ca-certificates \
  && pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]" bgutil-ytdlp-pot-provider \
  && git clone --depth 1 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/bgutil-pot \
  && cd /opt/bgutil-pot/server \
  && npm ci \
  && npx tsc \
  && apt-get clean \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
EXPOSE 3000

# Start local bgutil PO Token HTTP server on port 4416 in background, then start YouAudio
CMD ["sh", "-c", "node --max-old-space-size=192 /opt/bgutil-pot/server/build/main.js & exec node --max-old-space-size=256 server.js"]
