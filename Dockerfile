FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./

# Veritabanı Node'un yerleşik node:sqlite modülünü kullanır: derleme aracı gerekmez
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .

ENV NODE_ENV=production
# Render yalnızca PORT (varsayılan 10000) üzerinden dışarı açar: panel bu porta bağlanır.
# Canlı API iç ağda 3100'de kalır.
ENV LIVE_API_PORT=3100
ENV DASHBOARD_HOST=0.0.0.0
ENV LIVE_API_HOST=127.0.0.1

EXPOSE 10000

CMD ["npm", "start"]
