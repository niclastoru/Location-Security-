FROM node:22-slim
RUN apt-get update && apt-get install -y ca-certificates fontconfig fonts-dejavu-core
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
CMD ["node", "index.js"]
