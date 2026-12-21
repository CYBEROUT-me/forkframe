# Forkframe user guide

Start Forkframe with the `forkframe` command (see the README). It opens http://127.0.0.1:8765/start. The server does all processing; the browser only draws previews on the cards.

## Home

Drop any files on the home page, or choose them. Folders work too: drop one, or use Choose a folder, and every file inside it is added. Paste files or a screenshot with Ctrl+V (⌘+V on a Mac). Once files are there, dropping or pasting more adds to them; Choose other files starts over.

The files sit in a tray in the order they will be processed: drag a file, or press Alt and an arrow key, to move it, and × or Delete to take it out. Sort puts them in name, size, type or date order. Merge PDFs, Images to one PDF and Number and rename follow this order.

The shown file is previewed (image, video, audio, PDF, the first rows of a table, the text of a document, the entries of a ZIP) and the page offers only the actions that fit: convert, resize, compress, watermark or rotate images; convert, trim, make a GIF, extract audio or grab a frame from video; merge, split, compress PDFs, pick, reorder or rotate their pages, save their pages as images or extract their text; convert tables; remove metadata from photos, PDF and Office files; extract a ZIP; rename or zip any files. Type in Find to narrow a long list. Set the few options and choose Run, or press Ctrl+Enter.

You see what an action will do before you run it. The file stays in the left column where you dropped it, and the settings are on the right:

- Images show a live preview of the result, drawn in your browser as you change settings, with a before and after slider when the shape stays the same, the result's size in pixels and roughly how large the saved file will be. Adjust by hand crops (free or 1:1, 4:5, 3:2, 16:9, 9:16: drag the box or its handles, then Done), turns, mirrors and tunes light, contrast and color; these apply to every image before the action, and the server makes exactly what the preview shows.
- Video and audio actions with a start and end (Trim, Make a GIF, Grab a frame) show a timeline under the player: drag the handles or use the arrow keys (Shift for whole seconds), or play to a moment and choose Start here or End here. Play the part plays only what will be kept.
- Pick, reorder or rotate pages and PDF to images show pictures of the pages (the first 60). Click pages to choose them; with Pick, the numbers are the new order, and pages can be dragged to reorder them. All, None, Odd, Even and Reverse fill the list for you. The pictures are drawn by this Forkframe server and not kept.
- For any other action, Try on this file runs it on the shown file only and shows the result without downloading it, so you can check the settings before running it on every file.

The result appears above the files: one image with a before and after slider, a batch as a gallery where each file can be opened and downloaded on its own, and the size before and after. It also downloads at once unless you turn off Download automatically. Keep working on the result makes the result the new files, so you can run another action on it; the trail at the top goes back to any earlier step. Open as a workflow in the editor takes the same files into the editor as a workflow you can extend and save. Recent lists the last runs on this browser (names, sizes and types only); Use again picks the same action and settings, without any text you typed. Templates below start a workflow with the sample or your own files. Run uv run pytest tests/test_home.py tests/test_home_files.py tests/test_home_preview.py to check the quick actions.

## Workspace

Add FFmpeg and ffprobe to PATH for media. Try the sample walks through three exports without an account. Choose Projects for the dashboard, or Open editor for your guest draft. Template previews leave the guest draft unchanged. Save JSON or Save project before leaving a template. Reopen the walkthrough with Guide. Run uv run pytest tests/test_onboarding.py to check templates and sample exports. Guest editor opens the original local editor without registration.

Create a local account, then New project. Save project records the graph under the signed-in account. Use Open to import existing workflow JSON. Each project export saves pending changes before running. If a second tab saves first, export your edits via Save JSON before reloading. Version numbers detect conflicts. Only the latest version is stored. Upload source files again when reopening projects.

Run history shows up to 100 recent exports from saved projects, including failures, duration and output bytes. A successful run means the browser received the result. Interrupted tabs can leave running entries. Guest exports, home page actions and standalone API calls are excluded. Project deletion removes its history.

Accounts, projects and run history belong to the paid workspace (forkframe_ee) and are hidden in the community edition. SQLite uses ~/.forkframe/forkframe.sqlite3, the Railway volume or the FORKFRAME_DB environment path. Keep the database private. Back it up with the server stopped, or set FORKFRAME_BACKUP=1 for daily snapshots (see Server settings). It stores accounts, salted scrypt hashes, hashed session tokens, graph settings and run metadata. Sessions expire after seven days. No email verification, password recovery, hosted file storage or public deployment is configured. Run uv run pytest tests/test_accounts.py with the Playwright dependencies described below.

## Organization servers (Business edition)

A company runs its own Forkframe server and keeps every file inside its network. A license turns the server into an organization server:

- Everyone signs in, for every page and API call. Only /healthz answers without sign-in. Scripts use API keys.
- Members share the organization's projects, and roles decide who may change them.
- People can sign in with the company's identity provider (single sign-on).
- Sign-ins, changes and jobs are written to an audit log.

### License

Set FORKFRAME_LICENSE to the license text, or to the path of a file that holds it, and start the server. A license names the customer, the plan, the number of seats and the end date. The server checks its signature offline, without calling home. A license that does not verify stops the server with a message.

When the license expires, people can still sign in and work, but no one new can be added until it is renewed. forkframe license shows the license and how many seats are in use. Disabled people do not use a seat.

### First administrator

Without single sign-on, run on the server:

    forkframe user add you@company.com --role admin

It asks for a password. With single sign-on, set FORKFRAME_ADMINS=you@company.com instead: that person becomes an admin when they sign in. Other commands: forkframe user list, forkframe user role EMAIL editor, forkframe user disable EMAIL and forkframe user enable EMAIL.

### Roles

- **Member:** uses every tool and runs shared projects and saved workflows.
- **Editor:** also creates and changes projects and saved workflows.
- **Admin:** also manages people and API keys, and reads the audit log.

Open Admin from the Projects page to add people, change roles, disable accounts, reset passwords and create or revoke API keys. Disabling someone ends their sessions at once. The last active admin cannot be demoted or disabled.

API keys act with the editor role. A job is visible only to the person or key that started it.

### Single sign-on (OpenID Connect)

This works with Microsoft Entra ID, Google Workspace, Okta, Keycloak, Authentik and other OpenID Connect providers.

1. Register an application (a web client) with the provider. Use <your origin>/auth/oidc/callback as its redirect URI.
2. Set these variables on the server:
   - FORKFRAME_ORIGIN: the HTTPS address of the server.
   - FORKFRAME_OIDC_ISSUER: for example https://login.microsoftonline.com/<tenant id>/v2.0.
   - FORKFRAME_OIDC_CLIENT_ID and FORKFRAME_OIDC_CLIENT_SECRET.
   - FORKFRAME_OIDC_NAME: the text of the sign-in button.

Optional settings:

| Variable | Default | Meaning |
| --- | --- | --- |
| FORKFRAME_OIDC_NEW_USERS | member | role for people who sign in for the first time; none lets in only people added by an admin |
| FORKFRAME_OIDC_DOMAINS | any | allowed email domains, comma separated |
| FORKFRAME_OIDC_ADMIN_GROUPS, _EDITOR_GROUPS, _MEMBER_GROUPS | | when any is set, the role comes from the person's groups at every sign-in, and people in none of them are refused |
| FORKFRAME_OIDC_GROUPS_CLAIM | groups | the ID token claim with the groups |
| FORKFRAME_PASSWORD_LOGIN | admins with SSO, else on | who may sign in with a password: on, admins or off |
| FORKFRAME_SESSION_HOURS | 24 | how long a sign-in lasts |

With single sign-on, keep FORKFRAME_PASSWORD_LOGIN=admins so that an administrator can still get in when the provider is down.

### Audit log

The audit log records sign-ins and failed sign-ins, people and role changes, API key changes, project and saved-workflow changes, and every job: who started it, its result, file counts, sizes and duration. File names and contents are never written.

Each event carries the hash of the event before it. Check integrity on the Admin page reports an event that was changed or removed. Download CSV saves the events on screen.

Events are kept for FORKFRAME_AUDIT_DAYS (default 365). Behind a reverse proxy, set FORKFRAME_TRUST_PROXY=1 so that the log shows the caller's address from X-Forwarded-For.

### Automations

An automation runs a project or saved workflow without anyone pressing a button. It takes files from a folder or bucket and writes the results to another folder or bucket. Admins set them up under Admin → Automations.

**When it runs**

- When files arrive: the source is checked every N seconds (10 or more).
- Every N minutes.
- At set times on chosen weekdays, in the server's time zone.

**Which files it takes**

- Only files directly in the source. Subfolders, hidden files and unfinished downloads (.part, .crdownload, .tmp) are left alone.
- A file in a folder is taken once it has not changed for 5 seconds.
- At most 500 files and 512 MiB go into one job; the rest follow in the next job of the same run.

**Per job**

- Each file on its own: a broken file fails alone.
- All files together: for workflows that merge or archive.

**What happens to the files**

- Results keep their names. A file that already exists is not overwritten: a number is added, as in photo (2).png.
- After success, originals move to _processed/<date>/ in the source, or are deleted if you chose that.
- Files that fail move to _failed/<date>/, with a note <name>.error.txt beside them.
- A file larger than the upload limit goes straight to _failed.

**Where files can come from**

- **Folders and network shares.** Automations may use only folders inside FORKFRAME_FOLDERS. List them like PATH: separated by ; on Windows and : elsewhere. On Windows a share can be a UNC path such as \\fileserver\scans, if the account that runs Forkframe may open it. On Linux and in Docker, mount the share first and list the mount point. For example, with Docker:

      docker volume create --driver local --opt type=cifs --opt device=//fileserver/scans --opt o=username=svc-forkframe,password=...,uid=10001 scans
      docker run -v scans:/data/shares/scans -e FORKFRAME_FOLDERS=/data/shares ...

- **S3 and S3-compatible storage:** AWS S3, MinIO, Ceph, Wasabi and Cloudflare R2. Leave the endpoint empty for AWS. Give MinIO and others their address, such as https://minio.company.local:9000. The keys need permission to list, read, write and delete under the prefixes used.

Check access tests a folder or bucket before you save. Each automation keeps its last 200 runs: open History to see them.

Secret keys are encrypted in the database. The encryption key is FORKFRAME_SECRET_KEY if set, otherwise secret.key next to the database, created on first use. Back it up apart from the database: without it, stored secrets must be entered again.

Jobs from automations use the same queue, limits and audit log as everyone else. The audit log names them automation:<name>.

### Webhooks

Admin → Webhooks sends a signed JSON POST to another system when something finishes:

| Event | When | File names |
| --- | --- | --- |
| automation.done | a file or batch of an automation was processed; lists the results | yes |
| automation.failed | an automation could not process a file or batch; gives the error | yes |
| job.done, job.failed | any job: counts, sizes, duration | no |

The body is {"event", "id", "at", "data"}. Check the signature before trusting it:

    expected = "v1=" + hex(HMAC-SHA256(secret, X-Forkframe-Timestamp + "." + raw body))

Compare it with X-Forkframe-Signature, and refuse timestamps older than five minutes. The secret is shown once, when the webhook is added.

A delivery that does not get a 2xx answer is tried again after 10 seconds, 1 minute and 5 minutes. Redirects are not followed. Deliveries wait in memory, so a restart drops those not yet sent.

## One graph for any files

A workflow is one graph. A Files source takes any files: images, video, audio, PDFs, tables (CSV, TSV, XLSX, JSON), documents (DOCX, TXT, Markdown), ZIPs and others. Every node says which file types it takes (hover it in the library, or read the line under its name in the inspector). Files flow down every branch; a node takes the files it can handle and skips the rest, so one export can resize the photos, merge the PDFs and extract the soundtrack of a video from the same batch. After an export each card shows ✓ and the number of files it processed, or – and the number it skipped.

Steps that change the type say so: Extract frame turns a video into an image, Image to PDF turns images into PDF pages, Extract ZIP turns an archive into its files. Adding a node the selected card cannot feed starts a new branch from the source instead, with an output that fits. If / Else can test the file type, or the size and shape of images. Other files go down Else.

When nothing in the workflow takes the files you choose, the editor opens the matching template. Save JSON before switching if you changed the current workflow.

## Graph editor

Choose files or a folder, or use the built-in sample. Export sends the files and the graph to the server and downloads the result: a ZIP with one numbered folder per output that produced files, or just the files when only one output did. The results then open under the canvas: the files of each output with thumbnails, the total size against the input, and a preview of the file you click (image, video, audio, PDF or text). Download one file from there, or the whole ZIP again.

The toolbar keeps file actions in the Workflow menu: Templates opens a gallery of every template, grouped by kind, with its steps; Open loads a workflow file; Save JSON downloads one. Press Ctrl/Cmd+K for the command palette: type to find a command, a node to add or a template, use the arrows and press Enter. Press ? for the list of keyboard shortcuts. The overview map stays hidden until you turn it on with the map button next to the zoom controls. The editor follows the light or dark theme chosen in the top bar.

Select an Encode card and choose Add node to insert a transformation before that output. Select an intermediate card to insert a transformation for all downstream outputs. Add Encode to branch from the selected result. Duplicate copies one card with the same input. Drag between ports or choose Input in the inspector to change the upstream card. Removing a transformation reconnects its children to its input.

Drag cards to move them. Drag empty space to pan. Scroll to zoom. Ctrl/Cmd+D duplicates, Delete removes, Ctrl/Cmd+Z undoes and Ctrl/Cmd+Shift+Z redoes. Save JSON to preserve a graph across devices. Source files are excluded.

Up to 24 cards and six outputs. Up to 500 files and 512 MiB per export (FORKFRAME_UPLOAD_MB changes the upload limit); results are limited to 500 files and 512 MiB. Previews are scaled and do not simulate lossy compression.

## API

POST /api/v2/run runs a workflow: a multipart form with a graph field (the saved workflow JSON) and the files in files fields. A second source takes its files from files:<node id>. Add ?single=1 to get a single result file without a ZIP. The response headers X-Forkframe-Count and X-Forkframe-Report give the number of result files and, per node, how many files were done and skipped. Errors come back as JSON {"error": "message", "node": id} with a 4xx or 5xx status. Select API in the editor to copy a curl command for the current graph:

    curl -f http://127.0.0.1:8765/api/v2/run --form-string 'graph=<workflow JSON>' -F files=@photo.jpg -F files=@clip.mp4 -o result.zip

### Jobs

Every run is a job. /api/v2/run waits for it and returns the result; for long batches post the same form to /api/v2/jobs instead. It answers 202 at once with the job as JSON, and the job URL in Location:

- GET /api/v2/jobs/<id>: status (queued, running, done, failed, cancelled), position in the queue, progress ({"node": id, "files": made so far}), and when done the result name, size, count and report.
- GET /api/v2/jobs/<id>/result: the result file, or the error as JSON. It can be downloaded again until the result expires.
- DELETE /api/v2/jobs/<id>: cancel a job or delete its result now.

Jobs wait in the queue when all workers are busy; a full queue answers 503. Each job runs in its own process: when it runs too long or needs too much memory it is stopped and reported as failed. Inputs are deleted when the job ends, results after 30 minutes, and every job folder when the server stops.

### Saved workflows

Save a workflow under a short name (lowercase letters, digits, dashes) and scripts run it with files only:

    curl -f -X PUT http://127.0.0.1:8765/api/v2/workflows/thumbs --data-binary @thumbs.json
    curl -f http://127.0.0.1:8765/api/v2/workflows/thumbs/run -F files=@photo.jpg -o result.zip
    curl -f http://127.0.0.1:8765/api/v2/workflows/thumbs/jobs -F files=@photo.jpg

GET /api/v2/workflows lists them, GET and DELETE /api/v2/workflows/<name> read and remove one.

### API keys

Create a key on the server with forkframe key add NAME. It is printed once; the server stores only its hash. forkframe key list shows the keys and when they were last used, forkframe key remove NAME revokes one. Send it as Authorization: Bearer <key>. When the server has a password (FORKFRAME_PREVIEW_PASSWORD), scripts use a key instead of the password. A job made with a key can be read only with the same key.

### Server settings

| Variable | Default | Meaning |
| --- | --- | --- |
| FORKFRAME_WORKERS | 2 | jobs that run at the same time |
| FORKFRAME_QUEUE | 50 | jobs that may wait |
| FORKFRAME_JOB_MINUTES | 30 | longest run of one job |
| FORKFRAME_JOB_MEMORY_MB | 8192 | memory of one job, FFmpeg included (Linux and macOS; 0 turns it off) |
| FORKFRAME_JOB_THREADS | CPU cores, up to 16 | files of one job worked on at the same time; results keep the input order. 1 works on one file at a time |
| FORKFRAME_RESULT_MINUTES | 30 | how long results can be downloaded |
| FORKFRAME_JOBS_DIR | system temp | where job folders are made |
| FORKFRAME_UPLOAD_MB | 512 | largest upload of one run |
| FORKFRAME_DB | ~/.forkframe/forkframe.sqlite3 | API keys, saved workflows, workspace |
| FORKFRAME_BACKUP | off | 1: a daily gzipped snapshot of the database in a backups folder next to it, the newest 7 kept (first one 5 minutes after start) |
| FORKFRAME_BACKUP_S3_ENDPOINT, _BUCKET, _KEY_ID, _SECRET | none | with backups on, also upload each snapshot to S3-compatible storage such as Cloudflare R2 (https://<account>.r2.cloudflarestorage.com) |

The older single-file endpoints stay for scripts: /api/v1/run (one image, X-Recipe list of outputs, ZIP), /api/v1/convert (one image, one output) and /api/v1/media (one video or audio file).

## Development checks
See the README. tests/test_smoke.py requires Node.js.

## Node library
Press / to search. Enter inserts the first result and Escape clears the search. Click a library item to add it at the selected card, or drag it directly onto a card. The menu button toggles the library on narrow screens.
Brightness, contrast and saturation use 0-200% intensity (100% is unchanged). Invert preserves transparency. Background fills transparent areas with a solid color. These operations also work in the local API.

## Crop

Crop sits in the Transform section of the library (search crop, trim or aspect). It keeps a box of the image at that step, set in percent so it fits every image of a batch: left, top, width and height, each 0-100, with width and height at least 1% and the box inside the image. In pixels the box runs from round(left × W / 100) to round((left + width) × W / 100), and the same for top and height, at least 1 × 1 px. Drag the box in the inspector to move it, drag its handles to resize it, or type the numbers. Free, 1:1, 4:5, 3:2, 16:9 and 9:16 lock the shape to that ratio of the image at that step and pick the largest centered box; Whole image resets it. In the API a crop step is {"type": "crop", "left": 10, "top": 12.5, "w": 50, "h": 50}. Run uv run pytest tests/test_crop.py to check it.

## Effects

Blur, Sharpen and Watermark sit in the Effects section of the library. They also work after Extract frame.

Blur is a Gaussian blur with a radius of 1-100 px (standard deviation) at the output resolution. Edge pixels are extended, so borders do not fade. Sharpen is an unsharp mask with a 2 px radius and 0-200% intensity applied to color channels. Previews scale both radii to the preview size; the server applies them at full size.

Watermark draws up to 60 characters of text. Size is the text height as 1-50% of the shorter image side. Opacity is 0-100%. Position is a corner, the center or Tiled. The browser uses the system sans-serif font and the server uses the font bundled with Pillow 10.1+, so glyph shapes differ slightly while placement matches. Exports do not copy EXIF data such as camera details or GPS from the source. Run uv run pytest tests/test_effects.py to compare the preview with the export.

## Image formats

Forkframe reads JPEG, PNG, WebP, GIF, AVIF, BMP, TIFF, SVG and HEIC/HEIF and encodes WebP, JPEG, PNG, AVIF and GIF. Animated GIFs use their first frame. SVG files are rasterized in the browser before upload at their own size, or scaled up to 2048 px on the longer side if they are smaller, so Resize stays sharp. GIF keeps 1-bit transparency and ignores quality. Image to PDF also accepts GIF, AVIF and HEIC.

The API reads the same formats except SVG, which is only rasterized in the browser to keep external references out of the server. POST /api/v1/convert takes one image with X-Recipe {"fmt":"avif","q":70} and returns the encoded image without a ZIP. Run uv run pytest tests/test_formats.py to check all formats.

## Video and audio

Install FFmpeg with ffprobe, libx264, libvpx-vp9, libmp3lame and libopus on PATH. Use only trusted files on a private server.

Drop a video into the editor and the Video assets template opens: Extract frame with any image steps after it, and Extract audio. Set the frame time or use the playhead. Convert video and Extract audio each have their own trim range in seconds, width (aspect kept, height capped at 4096), audio controls and format. Videos without sound skip Extract audio. Audio-only MP4 and WebM files count as audio.

Convert video can also save an animated GIF: 12 frames per second, one color palette made for the clip, no sound. Trim it to a few seconds, since GIF files grow fast. Width 0 keeps the original width up to 480 px.

Normalization targets -16 LUFS in one pass before volume adjustment. Audio exports are stereo 48 kHz. Browser playback depends on installed codecs. Each FFmpeg operation has a 10 minute timeout.

POST /api/v1/media converts one file with one X-Recipe JSON object, without a graph. For example in Bash:

    curl -f http://127.0.0.1:8765/api/v1/media -H 'X-Recipe: {"fmt":"mp4","start":1,"end":5,"width":720,"crf":23,"mute":true}' --data-binary @clip.mp4 -o small.mp4

Supported fmt values are mp4, webm, gif, wav, mp3, m4a and png. Optional normalize is boolean and volume is a percentage from 0 to 200. End 0 means until EOF. Run uv run pytest tests/test_graph.py for the video workflow test.

## Files and PDFs

Drop PDFs, ZIPs or any other files, or use Folder for a mixed directory. Open examples/pdf-batch.json to try the supplied example. Save files is the output for any file type; it keeps the names the steps gave them.

The example extracts one archive level, filters PDFs, sorts by filename, merges pages, compresses content streams and names the result. For standalone pages insert Split PDF after Merge PDF. PDF pages keeps, reorders and rotates the pages of each PDF: blank keeps all, 2, 4 keeps two pages, 3, 1-2 puts page 3 first, 5-1 reverses five pages and a page can repeat. Rotate turns every kept page clockwise by 90, 180 or 270 degrees. A page the PDF does not have stops the run with its number. For a photo booklet insert Image to PDF then Merge PDF. Rename keeps extensions and supports {n} (001 onwards) and {name}.

Limits are 500 files, 500 PDF pages and six outputs. Folder paths are flattened and duplicate names receive numbered suffixes. Encrypted inputs are unsupported. Use trusted files only. PDF operations rebuild pages and may discard bookmarks, signatures, forms and metadata. Recompression does not guarantee smaller PDFs.

Test with uv run pytest tests/test_files.py tests/test_pages.py.

## Privacy, documents and tables

Remove metadata takes images, PDF, DOCX and XLSX and removes what a file says about where and how it was made: GPS location, camera and lens, author, company, editing software and comments. JPEG, PNG and WebP are edited byte by byte, so pixels and quality stay exactly the same; the orientation tag is kept, so photos stay upright. TIFF, AVIF, HEIC and GIF are saved again without metadata, already turned upright. PDF loses its document information and XMP metadata; DOCX and XLSX lose their document properties. Images with steps before Encode never carry metadata: Encode and Save files write new files.

PDF to images saves one PNG per page at 36-300 DPI (72 for screens, 150 for documents, 300 for print). Pages can be all, or a list such as 1, 3-5. Image steps and Encode work on the pages like on any image. Pages are limited to 24 megapixels and 500 per run.

Convert table reads CSV, TSV, XLSX (the first sheet) and JSON and writes CSV, XLSX or JSON. CSV files are read with the delimiter they use (comma, semicolon, tab or bar) and written as UTF-8 with a BOM, so Excel shows accents correctly. Numbers in CSV become numbers in XLSX and JSON; values with leading zeros, such as 007, stay text. JSON must be a list of objects or a list of lists; nested values are written as JSON text. Tables are limited to 200,000 rows and 5 million cells.

Extract text writes the plain text of PDF, DOCX, TXT and Markdown files as UTF-8 .txt. Scanned PDFs are pictures of text and give empty files unless Recognize text comes first. Run uv run pytest tests/test_docs.py to check these nodes.

## Scans, redaction, faces and office files

These steps run on the server with programs installed beside Forkframe. Files do not leave it. The Docker image has all of them. Elsewhere, install the ones you need:

| Step | Program | Windows | Debian, Ubuntu |
| --- | --- | --- | --- |
| Recognize text; Redact on scans and images | Tesseract 5 | winget install UB-Mannheim.TesseractOCR | apt install tesseract-ocr tesseract-ocr-rus … |
| Office to PDF | LibreOffice 7.4 or later | winget install TheDocumentFoundation.LibreOffice | apt install libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui |
| PDF/A | Ghostscript 9.5 or later | winget install ArtifexSoftware.GhostScript | apt install ghostscript |

Forkframe finds them on PATH or in their usual Windows folders. FORKFRAME_TESSERACT, FORKFRAME_SOFFICE and FORKFRAME_GHOSTSCRIPT give a path instead. A step whose program is missing stops the run and names the program. Hide faces needs nothing extra.

### Recognize text

Recognize text reads scans and photos of documents with Tesseract.

- Each image becomes a searchable PDF.
- In a PDF, pages that already have text stay as they are. The other pages get an invisible text layer over the picture, so you can search, select and copy their text.
- Choose every language the pages use. The Docker image has English, Russian, Ukrainian, German, French, Spanish, Italian, Portuguese, Dutch and Polish; on Debian, add tesseract-ocr-<code> for others.

Add Extract text after it to get .txt files, or PDF/A to archive the result.

### Redact

Redact puts black boxes over:

- email addresses;
- phone numbers, 9 to 15 digits;
- card numbers that pass the Luhn check, and IBANs with a valid check number;
- names or words you list, separated by commas, in any letter case.

How it works:

- A PDF page with a find is replaced by a picture of the page with the boxes drawn in. The text under them is gone from the file, not just covered.
- Pages with no find stay as they were.
- With Tesseract installed, a redacted page gets a text layer again, so the rest of it stays searchable.
- Pages without text, and images, are read with Tesseract in the chosen language.
- Comments, links and form fields are removed from every page, because they can hold the same data.

Recognition misses badly scanned or handwritten text, and patterns cannot know every format. Check redacted files before you share them.

### Hide faces

Hide faces finds faces turned to the camera or in profile, with the face detectors that come with OpenCV, and blurs, pixelates or blacks them out. Small, turned, covered or very dark faces can be missed. Check photos that matter.

### Office to PDF and PDF/A

Office to PDF converts these files with LibreOffice:

- Word, Excel and PowerPoint, old and new formats;
- OpenDocument;
- RTF, CSV, TSV, TXT and Markdown, which is converted as plain text.

Spreadsheets print as LibreOffice would print them. The Docker image has fonts that take the place of Arial, Times New Roman, Courier New, Calibri and Cambria without changing the layout.

How LibreOffice runs:

- Each job gets a fresh LibreOffice profile.
- Macros are turned off, and links to outside files are blocked.
- Documents can still refer to images on the web. Keep the server's outgoing network closed if that matters.

Turn on PDF/A for archives to get PDF/A-2b. The PDF/A step does the same for any PDF with Ghostscript, embedding fonts and an sRGB color profile. Encrypted PDFs must be unlocked first.

Docker builds leave LibreOffice out with --build-arg OFFICE=no, for a much smaller image without Office to PDF.

Run uv run pytest tests/test_privacy.py to check these steps. Tests skip the steps whose program is missing.

## Editing a graph

Shift-click cards to add or remove them from the selection. Ctrl/Cmd+A selects all. Ctrl/Cmd+G groups or ungroups the selection for dragging. Alt-click a single grouped card to work with it separately. Ctrl/Cmd+C and Ctrl/Cmd+V copy and paste processing cards and outputs within the editor. Sources stay in place. Right-click for the same controls. Use A to arrange, F to fit, and turn on the overview map to click where to go. B opens a full-window side-by-side preview of the original and processed image or extracted frame. Esc closes it.

For independent batches, choose Flow > Add file source. Select each source and choose its files in the inspector. Each has its own outputs. The graph stores source slots only. Select the files again after reopening. Add If / Else to a selected card to send matching files down the green branch and others down the orange one. Size tests use the original dimensions. Change the test on the gate and change the branch on each directly connected child. Save the project or JSON to retain multiple sources and conditions. Run uv run pytest tests/test_advanced.py to check routing, multiple sources, API parity, editing and persistence.
