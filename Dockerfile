FROM node:20-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY . .

ENV NODE_ENV=production
# Render PORT env variable'ını dashboard portu olarak kullan
# DASHBOARD_PORT unset ise PORT'a, o da unset ise 5173'e düşer
ENV LIVE_API_PORT=3100
ENV DASHBOARD_HOST=0.0.0.0
ENV LIVE_API_HOST=0.0.0.0

EXPOSE 10000

CMD ["npm", "start"]
