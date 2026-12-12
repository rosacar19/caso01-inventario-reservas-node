FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY gateway ./gateway
COPY scripts ./scripts
COPY db ./db
USER node
EXPOSE 8000 8080
CMD ["node", "src/servidor.js"]
