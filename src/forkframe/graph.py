"""The workflow graph: node catalog, file types and validation of untrusted graphs.

A graph is a forest. Each source receives any files; every other node has one
input (parent) and takes only the file types it accepts (nodes.json). Outputs
(out, video, audio, archive) end a branch. A step without an input, or below one,
is detached: it is kept but never runs.
"""
import json
import math
import re
from pathlib import Path, PurePosixPath

CATALOG = json.loads(Path(__file__).with_name('nodes.json').read_text(encoding='utf-8'))
NODES = CATALOG['nodes']
MEDIA = tuple(CATALOG['media'])
EXTENSIONS = {ext: kind for kind, exts in CATALOG['media'].items() for ext in exts}
OUTPUTS = {t for t, spec in NODES.items() if spec['produces'] is None}
IMAGE_STEPS = {'size', 'crop', 'turn', 'flip', 'mono', 'bright', 'contrast', 'sat', 'invert', 'bg', 'blur', 'sharpen', 'watermark'}
LIMITS = dict(nodes=24, outputs=6, name=45)
RULES = ('wide', 'portrait', 'square', 'width', 'type')
RATIOS = ('1:1', '4:5', '3:4', '2:3', '3:2', '4:3', '16:9', '9:16', '21:9')
MARKS = ('tl', 'tr', 'bl', 'br', 'center', 'tile')


def media_of(name):
    """File type from the extension: image, video, audio, pdf, table, doc, zip or file."""
    return EXTENSIONS.get(PurePosixPath(name).suffix.lower().lstrip('.'), 'file')


def accepts(node_type, media):
    allowed = NODES[node_type]['accepts']
    return 'any' in allowed or media in allowed


def passes(node_type, incoming):
    """File types a node hands on, given the types that reach it."""
    produced = NODES[node_type]['produces']
    taken = {m for m in incoming if accepts(node_type, m)}
    if produced is None or not taken:
        return set()
    if produced == 'same':
        return taken
    if produced == 'any':
        return set(MEDIA)
    return {produced}


class Invalid(ValueError):
    """A graph error a user can act on. node is the id of the node at fault."""

    def __init__(self, message, node=None):
        super().__init__(message)
        self.node = node


def _int(value, low, high):
    return type(value) is int and low <= value <= high


def _number(value, low, high):
    return type(value) in (int, float) and math.isfinite(value) and low <= value <= high


def _hex(value):
    return isinstance(value, str) and re.fullmatch(r'#[0-9a-fA-F]{6}', value) is not None


def _text(value, limit):
    return isinstance(value, str) and len(value) <= limit and value.isprintable()


def _lang(value):
    """Tesseract language codes: eng, or up to four joined by +, as rus+eng."""
    return isinstance(value, str) and re.fullmatch(r'[a-z]{3}(_[a-z]+)?(\+[a-z]{3}(_[a-z]+)?){0,3}', value) is not None


def _pages(value):
    """Page lists: blank for all, or 1, 3-5. PDF pages also reads 5-1 backwards."""
    return _text(value, 100) and re.fullmatch(r'\s*(\d+(\s*-\s*\d+)?(\s*,\s*\d+(\s*-\s*\d+)?)*)?\s*', value) is not None


def crop_ok(n):
    """Crop: left, top, w, h in percent of the image at that step; the box stays inside it."""
    left, top, w, h = (n.get(k) for k in ('left', 'top', 'w', 'h'))
    return (_number(left, 0, 100) and _number(top, 0, 100) and _number(w, 1, 100) and _number(h, 1, 100)
            and left + w <= 100 + 1e-9 and top + h <= 100 + 1e-9)


def _params(n):
    """True when the settings of node n are valid for its type."""
    t = n['type']
    if 'ratio' in n and n['ratio'] not in RATIOS:
        return False
    if t in ('bright', 'contrast', 'sat', 'sharpen'):
        return _int(n.get('amount'), 0, 200)
    if t == 'blur':
        return _int(n.get('radius'), 1, 100)
    if t == 'bg':
        return _hex(n.get('color'))
    if t == 'watermark':
        text = n.get('text')
        return (_text(text, 60) and text.strip() != '' and _int(n.get('size'), 1, 50)
                and _int(n.get('opacity'), 0, 100) and _hex(n.get('color')) and n.get('pos') in MARKS)
    if t == 'crop':
        return crop_ok(n)
    if t == 'size':
        return _int(n.get('w'), 1, 4096) and _int(n.get('h'), 1, 4096) and n.get('fit') in ('contain', 'cover')
    if t == 'out':
        return n.get('fmt') in ('png', 'jpeg', 'webp', 'gif', 'avif') and _int(n.get('q'), 1, 100)
    if t == 'gate':
        if n.get('rule') not in RULES:
            return False
        return n.get('media') in MEDIA if n['rule'] == 'type' else _int(n.get('limit'), 1, 50000)
    if t == 'frame':
        return _number(n.get('start'), 0, 86400)
    if t in ('video', 'audio'):
        formats = ('mp4', 'webm', 'gif') if t == 'video' else ('mp3', 'wav', 'm4a')
        start, end = n.get('start'), n.get('end')
        return (n.get('fmt') in formats and _number(start, 0, 86400) and _number(end, 0, 86400)
                and (end == 0 or end > start) and _int(n.get('width'), 0, 3840) and n['width'] % 2 == 0
                and _int(n.get('crf'), 16, 38) and _int(n.get('volume'), 0, 200)
                and type(n.get('mute')) is bool and type(n.get('normalize')) is bool)
    if t == 'filter':
        return _text(n.get('extensions'), 100) and _text(n.get('contains'), 100)
    if t == 'sort':
        return n.get('order') in ('Name', 'Size', 'Extension') and type(n.get('reverse')) is bool
    if t == 'rename':
        pattern = n.get('pattern')
        return _text(pattern, 100) and pattern.strip() != ''
    if t == 'pdfimg':
        return _int(n.get('dpi'), 36, 300) and _pages(n.get('pages'))
    if t == 'pages':
        return _pages(n.get('keep')) and type(n.get('rotate')) is int and n['rotate'] in (0, 90, 180, 270)
    if t == 'table':
        return n.get('fmt') in ('csv', 'xlsx', 'json')
    if t == 'ocr':
        return _lang(n.get('lang'))
    if t == 'redact':
        flags = [n.get(k) for k in ('emails', 'phones', 'cards')]
        return (all(type(f) is bool for f in flags) and _text(n.get('words'), 300) and _lang(n.get('lang'))
                and (any(flags) or n['words'].strip(' ,') != ''))
    if t == 'faces':
        return n.get('style') in ('blur', 'pixel', 'box')
    if t == 'docpdf':
        return type(n.get('pdfa')) is bool
    return True


def migrate(graph):
    """Version 2 graphs had a kind (video, audio, files); version 3 takes any files."""
    if isinstance(graph, dict) and graph.get('version') == 2:
        graph = {k: v for k, v in graph.items() if k != 'kind'}
        graph['version'] = 3
    return graph


def validate(graph):
    """Check an untrusted graph. Returns it (migrated) or raises Invalid."""
    graph = migrate(graph)
    if not isinstance(graph, dict) or graph.get('version') != 3:
        raise Invalid('Send a Forkframe workflow (version 3).')
    nodes = graph.get('nodes')
    if not isinstance(graph.get('name', ''), str) or len(graph.get('name', '')) > LIMITS['name']:
        raise Invalid('Use a workflow name of up to 45 characters.')
    if not isinstance(nodes, list) or not 1 <= len(nodes) <= LIMITS['nodes']:
        raise Invalid('Use 1 to 24 nodes.')
    byid = {}
    for n in nodes:
        if not isinstance(n, dict) or n.get('type') not in NODES or not _int(n.get('id'), 0, 10**9 - 1):
            raise Invalid('Unknown node type or id.')
        if n['id'] in byid:
            raise Invalid('Node ids must be unique.')
        byid[n['id']] = n
    if nodes[0]['type'] != 'src' or nodes[0]['id'] != 0:
        raise Invalid('The first node must be source 0.')
    if sum(n['type'] in OUTPUTS for n in nodes) > LIMITS['outputs']:
        raise Invalid('Use at most six outputs.')
    flows = {}

    def incoming(n, seen=()):
        """File types that reach node n; also checks the chain up to its source.

        None when n is detached: it has no input, or hangs below a node that has none.
        """
        if n['id'] in flows:
            return flows[n['id']]
        if n['type'] == 'src':
            flows[n['id']] = set(MEDIA)
            return flows[n['id']]
        if n.get('parent') is None:
            flows[n['id']] = None
            return None
        parent = byid.get(n.get('parent'))
        if parent is None or n['id'] in seen:
            raise Invalid('Connect every node to an input without loops.', n['id'])
        if parent['type'] in OUTPUTS:
            raise Invalid('Outputs end a branch.', n['id'])
        before = incoming(parent, (*seen, n['id']))
        flows[n['id']] = None if before is None else passes(parent['type'], before)
        return flows[n['id']]

    for n in nodes:
        name = n['type']
        if name == 'src':
            if 'parent' in n or (n['id'] and not (isinstance(n.get('slot'), str) and len(n['slot']) <= 64)):
                raise Invalid('Invalid source.', n['id'])
            continue
        if not _params(n):
            raise Invalid('Check the settings of this node.', n['id'])
        if n.get('lane') not in (None, 'if', 'else'):
            raise Invalid('Invalid branch.', n['id'])
        arriving = incoming(n)
        if arriving is not None and not any(accepts(name, m) for m in arriving):
            raise Invalid('This node cannot take the files its input produces.', n['id'])
    return graph


def children(graph, node_id):
    return [n for n in graph['nodes'] if n.get('parent') == node_id and n['type'] != 'src']


def detached(graph):
    """Ids of the nodes that have no path to a source: they are skipped by runs."""
    byid = {n['id']: n for n in graph['nodes']}
    found = set()
    for n in graph['nodes']:
        cur, seen = n, set()
        while cur['type'] != 'src' and cur['id'] not in seen:
            seen.add(cur['id'])
            if cur.get('parent') is None:
                found.add(n['id'])
                break
            cur = byid[cur['parent']]
    return found
