"""Run a workflow graph on a batch of files of any type.

Files flow from each source down the tree. A node takes the files it accepts
(nodes.json) and skips the rest; the report counts both for every node. Image
steps are collected and applied once, when an image is encoded or saved, so a
chain of steps decodes each image once.

The files of a node are worked on in parallel by a pool of threads (Pillow, pypdfium2 and
the external tools let go of the interpreter while they work); results keep the input order
and are collected one by one, so limits and progress behave as in a serial run.
"""
import io
import shutil
import subprocess
import tempfile
import threading
import time
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field, replace
from pathlib import Path, PurePosixPath

from PIL import Image

from . import graph as G
from .ops import docs, files, images, media, office, privacy

OUTPUT_LIMIT = 512 * 1024**2
OUTPUT_COUNT = 500
RAW = {'jpg': 'jpeg', 'jpeg': 'jpeg', 'png': 'png', 'webp': 'webp', 'gif': 'gif', 'avif': 'avif'}
MIME = {'png': 'image/png', 'jpeg': 'image/jpeg', 'jpg': 'image/jpeg', 'webp': 'image/webp', 'gif': 'image/gif',
        'avif': 'image/avif', 'pdf': 'application/pdf', 'zip': 'application/zip', 'csv': 'text/csv', 'tsv': 'text/tab-separated-values',
        'json': 'application/json', 'txt': 'text/plain; charset=utf-8', 'md': 'text/markdown; charset=utf-8',
        'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', **media.MIME}


@dataclass
class Item:
    """One file on its way through the graph. Uploads and renders stay on disk."""
    name: str
    media: str
    path: Path | None = None
    data: bytes | None = None
    steps: list = field(default_factory=list)
    dims: tuple | None = None
    silent: bool = False

    def read(self):
        return self.data if self.data is not None else self.path.read_bytes()

    @property
    def size(self):
        return len(self.data) if self.data is not None else self.path.stat().st_size

    @property
    def stem(self):
        return PurePosixPath(self.name).stem or 'file'


@dataclass
class Result:
    path: Path
    name: str
    mime: str
    count: int
    report: dict


def image_step(n):
    keys = {'size': ('w', 'h', 'fit'), 'crop': ('left', 'top', 'w', 'h'), 'bg': ('color',), 'blur': ('radius',),
            'watermark': ('text', 'size', 'opacity', 'color', 'pos')}.get(n['type'], ())
    if n['type'] in ('bright', 'contrast', 'sat', 'sharpen'):
        keys = ('amount',)
    return {'type': n['type'], **{k: n[k] for k in keys}}


def media_recipe(n):
    return {k: n[k] for k in ('start', 'end', 'fmt', 'width', 'crf', 'volume', 'normalize', 'mute')}


class Run:
    def __init__(self, graph, sources, folder, progress=None, threads=1):
        self.graph = G.validate(graph)
        # Detached cards (no input) are kept in saved projects but never run.
        skip = G.detached(self.graph)
        self.graph = {**self.graph, 'nodes': [n for n in self.graph['nodes'] if n['id'] not in skip]}
        self.sources = sources
        self.folder = Path(folder)
        self.report = {n['id']: {'done': 0, 'skipped': 0} for n in self.graph['nodes']}
        self.outputs = {n['id']: [] for n in self.graph['nodes'] if n['type'] in G.OUTPUTS}
        self.total = 0
        self.serial = 0
        self.progress = progress
        self.told = 0.0
        self.lock = threading.Lock()
        self.threads = threads or 1
        self.pool = None

    def tell(self, node, force=False):
        """Report the node at work and the files made so far, at most five times a second."""
        if self.progress and (force or time.monotonic() - self.told > 0.2):
            self.told = time.monotonic()
            self.progress({'node': node['id'], 'files': sum(map(len, self.outputs.values()))})

    # ---------- Helpers ----------

    def scratch(self):
        with self.lock:
            self.serial += 1
            serial = self.serial
        path = self.folder / f'step-{serial}'
        path.mkdir()
        return path

    def each(self, work, items):
        """work(item) for every item, in parallel; yields the results in the input order as they are ready.

        An error names the file it happened on."""
        def call(item):
            try:
                return work(item)
            except Exception as exc:
                if getattr(exc, 'item_name', None) is None:
                    try:
                        exc.item_name = item.name
                    except AttributeError:
                        pass
                raise
        if self.threads == 1 or len(items) < 2:
            return map(call, items)
        if self.pool is None:
            self.pool = ThreadPoolExecutor(self.threads, thread_name_prefix='forkframe-file')
        return self.pool.map(call, items)

    def on_disk(self, item):
        if item.path is None:
            item.path = self.scratch() / files.clean(item.name)
            item.path.write_bytes(item.data)
            item.data = None
        return item.path

    def dims(self, item):
        """Size of an image as it was loaded (If / Else tests the original)."""
        if item.dims is None:
            with Image.open(io.BytesIO(item.read()), formats=images.INPUTS) as im:
                w, h = im.size
                if im.getexif().get(0x0112, 1) in (5, 6, 7, 8):
                    w, h = h, w
            item.dims = (w, h)
        return item.dims

    def matches(self, gate, item):
        if gate['rule'] == 'type':
            return item.media == gate['media']
        if item.media != 'image':
            return False
        w, h = self.dims(item)
        return {'wide': w > h, 'portrait': h > w, 'square': w == h, 'width': w >= gate['limit']}[gate['rule']]

    def materialize(self, item):
        """Bytes of the file as it is now; images get their pending steps applied."""
        if item.media != 'image' or not item.steps:
            return item.name, item.read()
        ext = PurePosixPath(item.name).suffix.lower().lstrip('.')
        fmt = RAW.get(ext, 'png')
        name = item.name if ext in RAW else item.stem + '.png'
        return name, images.encode(images.apply(images.open_image(item.read()), item.steps), fmt, 92)

    def classify(self, items):
        """Videos without a picture track (audio-only MP4 or WebM) are audio; videos without sound are marked silent."""
        if not any(n['type'] in ('frame', 'video', 'audio') for n in self.graph['nodes']):
            return items
        for item in items:
            if item.media == 'video':
                tracks = media.probe_tracks(self.on_disk(item))
                item.media = 'video' if tracks['video'] else 'audio'
                item.silent = not tracks['audio']
        return items

    def collect(self, node, name, item=None, data=None):
        self.total += item.size if item else len(data)
        if self.total > OUTPUT_LIMIT or sum(map(len, self.outputs.values())) >= OUTPUT_COUNT:
            raise G.Invalid('Output exceeds 500 files or 512 MiB. Split the batch.', node['id'])
        self.outputs[node['id']].append((name, item.path if item and item.path else (item.data if item else data)))
        self.tell(node)

    # ---------- Nodes ----------

    def step(self, n, items):
        t = n['type']
        if t in G.IMAGE_STEPS:
            return [replace(i, steps=[*i.steps, image_step(n)]) for i in items]
        if t == 'gate':
            return items
        if t == 'frame':
            def frame(i):
                png, _ = media.render_media(self.on_disk(i), {'fmt': 'png', 'start': n['start']}, self.scratch())
                return Item(i.stem + '.png', 'image', data=png.read_bytes())
            return list(self.each(frame, items))
        if t == 'filter':
            extensions = {x.strip().lower().lstrip('.') for x in n['extensions'].split(',')} - {''}
            query = n['contains'].casefold()
            return [i for i in items if query in i.name.casefold()
                    and (not extensions or PurePosixPath(i.name).suffix.lower()[1:] in extensions)]
        if t == 'sort':
            key = {'Name': lambda i: i.name.casefold(), 'Size': lambda i: i.size,
                   'Extension': lambda i: PurePosixPath(i.name).suffix.lower()}[n['order']]
            return sorted(items, key=key, reverse=n['reverse'])
        if t == 'rename':
            out = []
            for k, i in enumerate(items, 1):
                base = n['pattern'].replace('{n}', f'{k:03}').replace('{name}', i.stem)
                out.append(replace(i, name=files.clean(base + PurePosixPath(i.name).suffix)))
            return out
        if t == 'unpack':
            out = []
            for i in items:
                for name, data in files.unpack(i.read(), files.LIMIT - sum(x.size for x in out), files.COUNT - len(out)):
                    out.append(Item(name, G.media_of(name), data=data))
            return self.classify(out)
        if t == 'strip':
            # Images with pending steps are re-encoded at the output, which drops metadata anyway.
            return list(self.each(lambda i: i if i.steps else replace(i, data=docs.strip_metadata(i.name, i.read()), path=None), items))
        if t == 'pdfimg':
            out = []
            for pages in self.each(lambda i: docs.pdf_images(i.name, i.read(), n['dpi'], n['pages']), items):
                out += [Item(name, 'image', data=data) for name, data in pages]
                if len(out) > docs.PAGES:
                    raise G.Invalid('PDF to images is limited to 500 pages per run.', n['id'])
            return out
        if t == 'pages':
            pairs = self.each(lambda i: files.pdf_pages(i.name, i.read(), n['keep'], n['rotate']), items)
            return [Item(name, 'pdf', data=data) for name, data in pairs]
        if t in ('table', 'text'):
            convert = (lambda i: docs.convert_table(i.name, i.read(), n['fmt'])) if t == 'table' else (lambda i: docs.extract_text(i.name, i.read()))
            return [Item(name, 'table' if t == 'table' else 'doc', data=data) for name, data in self.each(convert, items)]
        if t in ('ocr', 'redact', 'faces', 'docpdf', 'pdfa'):
            def one(i):
                name, data = self.materialize(i)
                if t == 'ocr':
                    name, data = privacy.ocr(name, data, n['lang'], self.scratch())
                elif t == 'redact':
                    name, data = privacy.redact(name, data, n, self.scratch())
                elif t == 'faces':
                    name, data, _ = privacy.hide_faces(name, data, n['style'])
                elif t == 'docpdf':
                    name, data = office.to_pdf(name, data, self.scratch(), n['pdfa'])
                else:
                    name, data = office.pdfa(name, data, self.scratch())
                return Item(name, G.media_of(name), data=data)
            return list(self.each(one, items))
        if t in ('topdf', 'merge', 'split', 'shrink'):
            pairs = list(self.each(self.materialize, items))
            return [Item(name, 'pdf', data=data) for name, data in files.pdf_step(pairs, t, n)]
        if t == 'out':
            encode = lambda i: images.encode(images.apply(images.open_image(i.read()), i.steps), n['fmt'], n['q'])
            for i, data in zip(items, self.each(encode, items)):
                self.collect(n, i.stem + '.' + n['fmt'], data=data)
            return []
        if t in ('video', 'audio'):
            render = lambda i: media.render_media(self.on_disk(i), media_recipe(n), self.scratch())[0]
            for i, dest in zip(items, self.each(render, items)):
                self.collect(n, i.stem + '.' + n['fmt'], Item(dest.name, t, path=dest))
            return []
        if t == 'archive':
            pack = lambda i: self.materialize(i) if i.steps else (i.name, None)
            for i, (name, data) in zip(items, self.each(pack, items)):
                self.collect(n, name, None if data is not None else i, data)
            return []
        raise G.Invalid('Unknown node.', n['id'])

    def flow(self, node, items):
        lanes = None
        if node['type'] == 'gate':
            yes = [i for i in items if self.matches(node, i)]
            lanes = {'if': yes, 'else': [i for i in items if not any(i is y for y in yes)]}
        for child in G.children(self.graph, node['id']):
            batch = lanes['else' if child.get('lane') == 'else' else 'if'] if lanes else items
            # Extract audio skips videos without sound, like files of another type.
            taken = [i for i in batch if G.accepts(child['type'], i.media) and not (child['type'] == 'audio' and i.silent)]
            stats = self.report[child['id']]
            stats['skipped'] += len(batch) - len(taken)
            stats['done'] += len(taken)
            if not taken:
                continue
            self.tell(child, force=True)
            try:
                result = self.step(child, taken)
            except (G.Invalid, FileNotFoundError, subprocess.TimeoutExpired):
                raise
            except Exception as exc:  # decoders raise many types; the user sees which node and file failed
                text = str(exc) if type(exc) is ValueError and str(exc).isascii() and 0 < len(str(exc)) < 120 else ''
                raise G.Invalid(text or 'Cannot process ' + (getattr(exc, 'item_name', None) or taken[0].name) + '.', child['id'])
            self.flow(child, result)

    # ---------- Whole run ----------

    def start(self, single=False):
        try:
            return self.finish(single)
        finally:
            if self.pool:
                self.pool.shutdown(wait=True, cancel_futures=True)

    def finish(self, single):
        for src in (n for n in self.graph['nodes'] if n['type'] == 'src'):
            items = self.classify([Item(files.clean(name), G.media_of(name), path=Path(path))
                                   for name, path in self.sources.get(src['id'], [])])
            self.report[src['id']]['done'] = len(items)
            self.flow(src, items)
        produced = [(n, self.outputs[n['id']]) for n in self.graph['nodes'] if n['type'] in G.OUTPUTS]
        count = sum(len(found) for _, found in produced)
        if not count:
            raise G.Invalid('No files reached an output. Check the file types, filters and conditions.')
        if single and count == 1:
            name, payload = next(found[0] for _, found in produced if found)
            name = files.clean(name)
            path = self.folder / 'result' / name
            path.parent.mkdir()
            if isinstance(payload, Path):
                shutil.move(payload, path)
            else:
                path.write_bytes(payload)
            ext = PurePosixPath(name).suffix.lower().lstrip('.')
            return Result(path, name, MIME.get(ext, 'application/octet-stream'), 1, self.report)
        folders = sum(1 for _, found in produced if found) > 1
        path = self.folder / 'Forkframe.zip'
        with zipfile.ZipFile(path, 'w') as archive:
            for index, (_, found) in enumerate(produced, 1):
                for name, payload in files.unique([(name, payload) for name, payload in found]):
                    arcname = f'{index}/{name}' if folders else name
                    method = zipfile.ZIP_DEFLATED if G.media_of(name) in ('file', 'table', 'doc') else zipfile.ZIP_STORED
                    if isinstance(payload, Path):
                        archive.write(payload, arcname, method)
                    else:
                        archive.writestr(arcname, payload, method)
        return Result(path, 'Forkframe.zip', 'application/zip', count, self.report)


def run(graph, sources, folder=None, single=False, progress=None, threads=1):
    """sources maps a source node id to [(file name, path)]. Returns a Result in folder.

    progress, when given, is called with {'node': id, 'files': made so far} while the run works.
    """
    folder = Path(folder or tempfile.mkdtemp(prefix='forkframe-run-'))
    folder.mkdir(parents=True, exist_ok=True)
    return Run(graph, sources, folder, progress, threads).start(single)
