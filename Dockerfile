# syntax=docker/dockerfile:1
# One image for the whole product: the React UI is built first, then served
# by the FastAPI backend alongside the API.

# ---- Build the React UI ----
FROM node:22-alpine AS ui
WORKDIR /ui
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/index.html frontend/vite.config.js frontend/eslint.config.js ./
COPY frontend/public ./public
COPY frontend/src ./src
RUN npm run build

# ---- Python runtime ----
FROM python:3.12-slim AS final
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app/backend
COPY backend/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY backend/evidence ./evidence
COPY --from=ui /ui/dist /app/frontend/dist
# The landing site: static files, served as delivered at / (the product starts at /login).
COPY frontend/landing /app/frontend/landing

# Run as an ordinary user, not root.
RUN useradd --system --uid 10001 --no-create-home app
USER app

# Most container hosts pass the port to listen on as PORT.
ENV PORT=8000
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/api/health' % os.environ.get('PORT','8000'), timeout=4)"
# Security fix F21: only trust X-Forwarded-For from the proxy in front (FORWARDED_ALLOW_IPS, e.g. the host's
# load balancer range). Default 127.0.0.1, so a container reached directly cannot fake its address.
ENV FORWARDED_ALLOW_IPS=127.0.0.1
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT} --proxy-headers --forwarded-allow-ips=${FORWARDED_ALLOW_IPS}"]
