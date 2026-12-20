"""One graph for any files: the engine and POST /api/v2/run."""
import io
import json
import subprocess
import urllib.request
import uuid
import zipfile

import pytest
from PIL import Image
from pypdf import PdfReader, PdfWriter

from forkframe import engine
from forkframe.graph import Invalid, validate
from forkframe.ops.images import render
from support import live_server


def png(size=(120, 80), color='red'):
    buf = io.BytesIO()
    Image.new('RGB', size, color).save(buf, 'PNG')
    return buf.getvalue()


def pdf(pages=2):
    w = PdfWriter()
    for _ in range(pages):
        w.add_blank_page(200, 200)
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def graph(*nodes):
    return {'version': 3, 'name': 'Test', 'nodes': [{'id': 0, 'type': 'src', 'x': 0, 'y': 0}, *nodes]}


def node(id, type, parent=0, **params):
    return {'id': id, 'type': type, 'parent': parent, 'x': 0, 'y': 0, **params}


def run(tmp_path, g, files, single=False, sources=None):
    inbox = tmp_path / 'in'
    inbox.mkdir(exist_ok=True)
    paths = []
    for name, data in files:
        p = inbox / name
        p.write_bytes(data)
        paths.append((name, p))
    return engine.run(g, sources or {0: paths}, tmp_path / 'work', single)


def names(result):
    with zipfile.ZipFile(result.path) as z:
        return sorted(z.namelist())


ENCODE = dict(fmt='png', q=90)


def test_images_match_the_image_api(tmp_path):
    g = graph(node(1, 'size', w=1600, h=1200, fit='contain'), node(2, 'out', 1, fmt='webp', q=85),
              node(3, 'size', w=400, h=400, fit='cover'), node(4, 'mono', 3), node(5, 'out', 4, fmt='png', q=85))
    result = run(tmp_path, g, [('red.png', png())])
    assert names(result) == ['1/red.webp', '2/red.png']
    reference = render(png(), [dict(fmt='png', q=85, steps=[dict(type='size', w=400, h=400, fit='cover'), dict(type='mono')])])
    with zipfile.ZipFile(result.path) as z, zipfile.ZipFile(io.BytesIO(reference)) as r:
        assert Image.open(io.BytesIO(z.read('1/red.webp'))).size == (1600, 1067)
        assert z.read('2/red.png') == r.read(r.namelist()[0])
    assert result.report[1] == {'done': 1, 'skipped': 0}


def test_mixed_batch_takes_each_type_where_it_fits(tmp_path):
    g = graph(node(1, 'size', w=50, h=50, fit='cover'), node(2, 'out', 1, **ENCODE),
              node(3, 'split'), node(4, 'archive', 3),
              node(5, 'filter', extensions='txt', contains=''), node(6, 'archive', 5))
    files = [('a.png', png()), ('b.jpg', png((30, 60))), ('doc.pdf', pdf(3)), ('notes.txt', b'hello'), ('data.bin', b'\0')]
    result = run(tmp_path, g, files)
    assert names(result) == ['1/a.png', '1/b.png', '2/doc-001.pdf', '2/doc-002.pdf', '2/doc-003.pdf', '3/notes.txt']
    assert result.report[1] == {'done': 2, 'skipped': 3}
    assert result.report[3] == {'done': 1, 'skipped': 4}
    assert result.report[5] == {'done': 5, 'skipped': 0}
    assert result.report[6] == {'done': 1, 'skipped': 0}


def test_condition_on_file_type_and_size(tmp_path):
    g = graph(node(1, 'gate', rule='type', media='image'), node(2, 'gate', 1, lane='if', rule='wide', limit=1),
              node(3, 'out', 2, lane='if', fmt='jpeg', q=80), node(4, 'out', 2, lane='else', **ENCODE),
              node(5, 'archive', 1, lane='else'))
    result = run(tmp_path, g, [('wide.png', png((90, 40))), ('tall.png', png((40, 90))), ('doc.pdf', pdf(1))])
    assert names(result) == ['1/wide.jpeg', '2/tall.png', '3/doc.pdf']


def test_zip_and_pdf_steps(tmp_path):
    inner = io.BytesIO()
    with zipfile.ZipFile(inner, 'w') as z:
        z.writestr('pics/2.png', png((20, 20), 'blue'))
        z.writestr('pics/1.png', png((20, 30), 'green'))
        z.writestr('readme.md', b'# hi')
    g = graph(node(1, 'unpack'), node(2, 'sort', 1, order='Name', reverse=False), node(3, 'topdf', 2),
              node(4, 'merge', 3), node(5, 'rename', 4, pattern='book-{n}'), node(6, 'archive', 5))
    result = run(tmp_path, g, [('pics.zip', inner.getvalue())])
    assert names(result) == ['book-001.pdf']
    with zipfile.ZipFile(result.path) as z:
        assert len(PdfReader(io.BytesIO(z.read('book-001.pdf'))).pages) == 2
    assert result.report[3] == {'done': 2, 'skipped': 1}


def test_saved_images_keep_their_format_with_steps(tmp_path):
    g = graph(node(1, 'turn'), node(2, 'archive', 1))
    result = run(tmp_path, g, [('photo.jpg', png((30, 10)))], single=True)
    assert result.name == 'photo.jpg' and result.mime == 'image/jpeg'
    assert Image.open(result.path).size == (10, 30)


def test_single_file_and_no_output(tmp_path):
    g = graph(node(1, 'out', fmt='webp', q=80))
    result = run(tmp_path, g, [('one.png', png())], single=True)
    assert result.name == 'one.webp' and result.path.read_bytes()[:4] == b'RIFF'
    other = tmp_path / 'other'
    other.mkdir()
    with pytest.raises(Invalid, match='No files reached'):
        run(other, g, [('notes.txt', b'x')])


def test_validation():
    old = {'version': 2, 'name': 'Files', 'kind': 'files', 'nodes': [{'id': 0, 'type': 'src', 'x': 0, 'y': 0}, node(1, 'archive')]}
    assert validate(old)['version'] == 3 and 'kind' not in validate(old)
    bad = [
        (graph(node(1, 'size', w=10, h=10, fit='cover'), node(2, 'frame', 1, start=0)), 2),   # an image has no frames
        (graph(node(1, 'out', **ENCODE), node(2, 'mono', 1)), 2),                             # outputs end a branch
        (graph(node(1, 'mono', 2), node(2, 'mono', 1)), 1),                                   # loop
        (graph(node(1, 'size', w=0, h=10, fit='cover')), 1),                                  # settings
        (graph(node(1, 'gate', rule='type', media='movie')), 1),
    ]
    for g, at in bad:
        with pytest.raises(Invalid) as exc:
            validate(g)
        assert exc.value.node == at, g


def test_detached_cards_are_kept_and_skipped(tmp_path):
    loose = {'id': 3, 'type': 'out', 'x': 0, 'y': 0, 'fmt': 'jpeg', 'q': 80}          # no parent at all
    tail = node(5, 'out', 4, fmt='jpeg', q=80)
    g = graph(node(1, 'mono'), node(2, 'out', 1, **ENCODE), loose, {**node(4, 'mono'), 'parent': None}, tail)
    assert validate(g) is g and len(g['nodes']) == 6
    result = run(tmp_path, g, [('a.png', png())])
    assert names(result) == ['a.png']
    assert 3 not in result.report and 5 not in result.report and result.report[2]['done'] == 1
    # Only detached cards: nothing reaches an output.
    other = tmp_path / 'other'
    other.mkdir()
    with pytest.raises(Invalid, match='No files reached'):
        run(other, graph(loose), [('a.png', png())])
    # A missing parent id, an output used as input and loops are still errors.
    for bad, at in [(graph(node(1, 'mono', 9)), 1), (graph(node(1, 'out', 0, **ENCODE), node(2, 'mono', 1)), 2)]:
        with pytest.raises(Invalid) as exc:
            validate(bad)
        assert exc.value.node == at


def test_ratio_is_checked_and_ignored_by_runs(tmp_path):
    size = dict(w=60, h=40, fit='cover')
    ok = graph(node(1, 'size', ratio='3:2', **size), node(2, 'out', 1, **ENCODE))
    result = run(tmp_path, ok, [('a.png', png())], single=True)
    assert Image.open(result.path).size == (60, 40)
    for value in ('5:7', 3, None, ''):
        with pytest.raises(Invalid) as exc:
            validate(graph(node(1, 'size', ratio=value, **size)))
        assert exc.value.node == 1


def multipart(fields):
    boundary = uuid.uuid4().hex
    body = io.BytesIO()
    for name, filename, data in fields:
        disposition = f'form-data; name="{name}"' + (f'; filename="{filename}"' if filename else '')
        body.write(f'--{boundary}\r\nContent-Disposition: {disposition}\r\n\r\n'.encode() + data + b'\r\n')
    body.write(f'--{boundary}--\r\n'.encode())
    return body.getvalue(), 'multipart/form-data; boundary=' + boundary


def post(url, fields):
    data, kind = multipart(fields)
    req = urllib.request.Request(url, data, {'Content-Type': kind}, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return res.status, res.headers, res.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.headers, exc.read()


def test_http_api(tmp_path):
    clip = tmp_path / 'clip.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=15', '-f', 'lavfi',
                    '-i', 'sine=frequency=440', '-t', '1', '-c:v', 'libx264', '-c:a', 'aac', str(clip)], check=True)
    g = graph(node(1, 'frame', start=0.5), node(2, 'size', 1, w=160, h=160, fit='contain'), node(3, 'out', 2, fmt='jpeg', q=80),
              node(4, 'audio', **{'start': 0, 'end': 0, 'fmt': 'mp3', 'width': 0, 'crf': 23, 'volume': 100,
                                   'normalize': False, 'mute': False}),
              node(5, 'out', 0, fmt='webp', q=80), {'id': 6, 'type': 'src', 'slot': 'b', 'x': 0, 'y': 0},
              node(7, 'archive', 6))
    with live_server() as srv:
        status, headers, body = post(srv.url + '/api/v2/run', [
            ('graph', None, json.dumps(g).encode()), ('files', 'clip.mp4', clip.read_bytes()),
            ('files', 'still.png', png()), ('files:6', 'notes.txt', b'hello')])
        assert status == 200, body
        with zipfile.ZipFile(io.BytesIO(body)) as z:
            assert sorted(z.namelist()) == ['1/clip.jpeg', '2/clip.mp3', '3/still.webp', '4/notes.txt']
            assert Image.open(io.BytesIO(z.read('1/clip.jpeg'))).size == (160, 90)
        report = json.loads(headers['X-Forkframe-Report'])
        assert report['1'] == {'done': 1, 'skipped': 1} and report['5'] == {'done': 1, 'skipped': 1}

        single = graph(node(1, 'out', fmt='png', q=90))
        status, headers, body = post(srv.url + '/api/v2/run?single=1', [
            ('graph', None, json.dumps(single).encode()), ('files', 'still.png', png())])
        assert status == 200 and headers['Content-Type'] == 'image/png' and 'still.png' in headers['Content-Disposition']

        broken = graph(node(1, 'out', fmt='bmp', q=90))
        status, _, body = post(srv.url + '/api/v2/run', [('graph', None, json.dumps(broken).encode()), ('files', 'a.png', png())])
        assert status == 400 and json.loads(body) == {'error': 'Check the settings of this node.', 'node': 1}
