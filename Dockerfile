FROM node:24-bookworm-slim AS frontend-build

WORKDIR /app/frontend
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_PUBLIC_API_BASE=""

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build && npm prune --omit=dev

FROM python:3.13-slim-bookworm AS backend-deps

COPY --from=ghcr.io/astral-sh/uv:0.11.33 /uv /uvx /usr/local/bin/
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PROJECT_ENVIRONMENT=/app/backend/.venv
WORKDIR /app/backend

COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend/app ./app
RUN uv sync --frozen --no-dev

FROM backend-deps AS backend-test

WORKDIR /app/backend
COPY backend/tests ./tests
RUN uv sync --frozen --extra dev && uv run --extra dev pytest

FROM python:3.13-slim-bookworm AS runtime

ENV PYTHONUTF8=1 \
    PYTHONIOENCODING=utf-8 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/app/backend/.venv/bin:$PATH" \
    SONGLIST_DATA_DIR=/app/data \
    SONGLIST_ASSETS_DIR=/app/assets/dist \
    SONGLIST_FRONTEND_OUT=/app/frontend/out \
    SONGLIST_DEV_CORS_ORIGINS="" \
    SONGLIST_UPSTREAM_MODE=live \
    NEXT_TELEMETRY_DISABLED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    BROWSER_USE_AUTO_LOGIN=false \
    ANONYMIZED_TELEMETRY=false \
    TZ=Asia/Shanghai

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata libatomic1 libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 app \
    && useradd --uid 10001 --gid app --create-home app \
    && mkdir -p /app/data \
    && chown -R app:app /app

WORKDIR /app/backend
COPY --from=frontend-build /usr/local/bin/node /usr/local/bin/node
RUN node --version

COPY --from=backend-deps /app/backend/.venv /app/backend/.venv
RUN .venv/bin/playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*
COPY backend/app ./app
COPY --from=frontend-build /app/frontend/out /app/frontend/out
COPY --from=frontend-build /app/frontend/scripts /app/frontend/scripts
COPY --from=frontend-build /app/frontend/node_modules /app/frontend/node_modules
COPY --from=frontend-build /app/frontend/package.json /app/frontend/package.json
COPY assets/dist /app/assets/default

RUN mkdir -p /app/assets/dist \
    && python --version \
    && node --version \
    && chown -R app:app /app/data /app/assets
USER app

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"]
CMD ["sh", "-c", "cp -a /app/assets/default/. /app/assets/dist/ && exec python -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --workers 1"]
