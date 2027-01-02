FROM node:22-slim
RUN apt-get update && apt-get install -y ca-certificates fontconfig fonts-dejavu-core fonts-noto-color-emoji && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
# Stimmen für !tts vor dem restlichen Code, damit sie nicht jedes Mal neu geladen werden
COPY lib/voices.js ./lib/
RUN node lib/voices.js
COPY . .
CMD ["node", "index.js"]
