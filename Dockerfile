# Build the web interface.
FROM node:24-slim AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
# The node catalog is shared with the server.
COPY src/forkframe/nodes.json /app/src/forkframe/nodes.json
COPY frontend/ ./
RUN npm run build

FROM python:3.11-slim-bookworm
# EDITION=community removes the Business code from an image built where it is present.
ARG EDITION=cloud
# OFFICE=no leaves out LibreOffice, the largest part of the image: Office to PDF then reports it is missing.
ARG OFFICE=yes
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HOST=0.0.0.0 PORT=8080 FORKFRAME_DB=/data/forkframe/forkframe.sqlite3
WORKDIR /app
# Tesseract reads scans (English, Russian, Ukrainian, German, French, Spanish, Italian, Portuguese, Dutch, Polish).
# Ghostscript writes PDF/A. LibreOffice converts office files, with fonts that match Arial, Times, Calibri and Cambria.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg gosu ghostscript \
        tesseract-ocr tesseract-ocr-eng tesseract-ocr-rus tesseract-ocr-ukr tesseract-ocr-deu tesseract-ocr-fra \
        tesseract-ocr-spa tesseract-ocr-ita tesseract-ocr-por tesseract-ocr-nld tesseract-ocr-pol \
    && if [ "$OFFICE" = yes ]; then apt-get install -y --no-install-recommends libreoffice-writer-nogui \
        libreoffice-calc-nogui libreoffice-impress-nogui fonts-liberation2 fonts-dejavu-core fonts-crosextra-carlito \
        fonts-crosextra-caladea; fi \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --no-create-home --uid 10001 --shell /usr/sbin/nologin forkframe
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv
COPY pyproject.toml README.md uv.lock ./
# Exactly the package versions in uv.lock (with hashes), then Forkframe itself.
RUN uv export --frozen --no-dev --no-emit-project -o /tmp/locked.txt \
    && python -m pip install --no-cache-dir --require-hashes -r /tmp/locked.txt \
    && rm /tmp/locked.txt
COPY src ./src
COPY --from=web /app/src/forkframe/static ./src/forkframe/static
RUN python -m pip install --no-cache-dir --no-deps . \
    && if [ "$EDITION" = community ]; then rm -rf "$(python -c 'import forkframe_ee, os; print(os.path.dirname(forkframe_ee.__file__))')"; fi \
    && rm -rf /app/src
EXPOSE 8080
CMD ["sh","-ec","install -d -m 700 -o forkframe -g forkframe /data/forkframe && exec gosu forkframe forkframe --no-browser"]
