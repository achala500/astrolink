# ==============================================================================
# Stage 1: Build Frontend (Vite + React + Tailwind CSS)
# ==============================================================================
FROM node:22-alpine AS frontend-builder
WORKDIR /app/frontend

COPY frontend/package*.json ./
RUN npm ci

COPY frontend/ ./
RUN npm run build

# ==============================================================================
# Stage 2: Production Python Runtime Environment
# ==============================================================================
FROM python:3.13-slim-bookworm

WORKDIR /app

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8080 \
    HOME=/home/appuser

# Install required system shared libraries for OpenCV, LibRaw, and camera tethering
RUN apt-get update && apt-get install -y --no-install-recommends \
    libgl1 \
    libglib2.0-0 \
    libgomp1 \
    libgphoto2-6 \
    gphoto2 \
    libraw20 \
    curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 --system appuser \
    && useradd --uid 10001 --gid 10001 --system --create-home --home-dir /home/appuser --shell /usr/sbin/nologin appuser \
    && mkdir -p /home/appuser/.astrolink/attachments \
    && chown -R appuser:appuser /home/appuser/.astrolink

# Install Python requirements
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Copy backend source code and bridge agent
COPY backend/ ./backend/
COPY desktop_launcher.py astrolink_camera_agent.py ./

# Copy pre-built React frontend assets from Stage 1 into frontend/dist
COPY --from=frontend-builder /app/frontend/dist ./frontend/dist

USER 10001:10001

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD sh -c 'curl -f http://localhost:${PORT:-8080}/api/health || exit 1'

# Launch Uvicorn server binding dynamically to PORT for Render/Fly/Railway/Cloud Run
CMD ["sh", "-c", "uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT:-8080}"]
