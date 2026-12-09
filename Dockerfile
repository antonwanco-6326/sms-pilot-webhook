FROM node:22.18-bookworm-slim
ENV NODE_ENV=production PORT=3000
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit
COPY . ./
EXPOSE 3000
CMD ["node", "server.js"]
