# Forkframe

Visual workflows for images, video, audio, PDFs, spreadsheets, documents and file batches. Drop a file on the home page for a quick action, or build a graph of nodes in the editor; the server processes the files and returns the results. Files stay on your machine.

This is the Community edition: free and open source under the Apache License 2.0.

Try it without installing anything at [forkframe.app](https://forkframe.app): image, PDF, file and branching steps run there inside your browser, and those files are never uploaded. Video, audio, OCR and office steps run on [Forkframe Cloud](https://cloud.forkframe.app) when you choose, or on your own machine with the Community edition below.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/editor-dark.webp">
  <img alt="The Forkframe editor: a sample image flows through Resize and Encode nodes, with a live preview on every node" src="docs/screenshots/editor-light.webp">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/home-dark.webp">
  <img alt="The Forkframe home page: a dropped photo with its details, a live preview and the suggested actions" src="docs/screenshots/home-light.webp">
</picture>

## Run it with Docker

```sh
docker run -d --name forkframe -p 127.0.0.1:8080:8080 -v forkframe:/data ghcr.io/cyberout-me/forkframe
```

Then open http://127.0.0.1:8080/start. The image has FFmpeg, Tesseract (ten languages), Ghostscript and LibreOffice, for every node. It runs on x86-64 and ARM. Update with `docker pull ghcr.io/cyberout-me/forkframe` and start it again; pin a version such as `ghcr.io/cyberout-me/forkframe:0.2` to choose when to move.

The Community edition has no sign-in. Keep it on `127.0.0.1` as above, or behind your own access control; do not expose it to a network you do not trust.

## Run it from source

Forkframe needs Python 3.10+, [uv](https://docs.astral.sh/uv/) and Node.js 20+ to build the web interface. FFmpeg is optional and only used by video and audio nodes.

```sh
python -m pip install uv          # once, if uv is missing
npm --prefix frontend ci          # once, and after pulling frontend changes
npm --prefix frontend run build   # writes src/forkframe/static
uv run forkframe                  # installs dependencies on first run, then opens http://127.0.0.1:8765/start
```

To get a `forkframe` command in every terminal, install it once with `uv tool install --editable .` and run `forkframe`. Options: `--port 9000`, `--host 0.0.0.0`, `--no-browser`, `--log-level info`. Every workflow run is a job in a queue and runs in its own process with a time and memory limit, so the server keeps answering during long renders and a broken file only ends its own job. Inputs are deleted when a job ends, results after 30 minutes, everything when the server stops. API keys for scripts: `forkframe key add NAME`, `forkframe key list`, `forkframe key remove NAME`. Uploads are limited to 512 MiB per export; set `FORKFRAME_UPLOAD_MB` to change it.

See [docs/USER_GUIDE.md](docs/USER_GUIDE.md) for the editor, the nodes and the API.

## Editions

| | Community | Business |
|---|---|---|
| Editor, every node, home page quick actions, API | yes | yes |
| Sign-in for everyone, roles, admin page | | yes |
| Single sign-on (OpenID Connect), audit log | | yes |
| Projects and run history shared by a team | | yes |
| Automations: hot folders, S3 buckets, schedules, webhooks | | yes |
| License | Apache 2.0, free | per person, yearly |

The Business edition is a separate, licensed image for organizations that run Forkframe on their own servers: see [buy.forkframe.app](https://buy.forkframe.app).

## Layout

```
src/forkframe/            the server
  cli.py                  forkframe command: checks, server start, browser
  app.py                  HTTP API and pages (FastAPI)
  config.py               environment settings
  nodes.json              node catalog shared with the frontend: file types each node takes and makes
  graph.py                workflow validation and type flow
  engine.py               runs a workflow on any files
  jobs.py                 job queue: worker threads, one process per job, limits, cleanup
  store.py                API keys and saved workflows (SQLite)
  ops/images.py           image recipes (Pillow): resize, color, effects, encode
  ops/media.py            video and audio through FFmpeg
  ops/files.py            ZIP, rename, filter and PDF batches
  ops/docs.py             metadata removal, PDF pages as images, tables (CSV, XLSX, JSON), text
  ops/privacy.py          OCR (Tesseract), redaction, hiding faces (OpenCV)
  ops/office.py           office files to PDF (LibreOffice), PDF/A (Ghostscript)
  ops/tools.py            finding and running external programs
frontend/                 web interface: TypeScript, React, React Flow, Vite
tests/                    pytest suite, including Playwright browser tests
docs/USER_GUIDE.md        how the editor, nodes and API work
examples/                 sample workflows
releases/                 notes of each release
```

## Develop

```sh
uv sync                                  # create .venv with dev tools
uv run playwright install chromium       # once, for browser tests
npm --prefix frontend run build          # the Python tests use the built interface
uv run pytest                            # all tests
npm --prefix frontend test               # graph model unit tests (Vitest)
```

For frontend work, keep `forkframe --no-browser` running on port 8765 and start `npm --prefix frontend run dev`, then open http://127.0.0.1:5173.

## Contributing

Issues and pull requests are welcome. By sending a pull request you agree that your contribution is licensed under the Apache License 2.0.
