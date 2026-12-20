"""Files of a node are worked on in parallel: the results are the same as one by one, in the same order."""
import io
import zipfile

import pytest
from PIL import Image
from pypdf import PdfWriter

from forkframe import engine
from forkframe.graph import Invalid


def chain(*steps):
    nodes = [{'id': 0, 'type': 'src', 'x': 0, 'y': 0}]
    for i, step in enumerate(steps, 1):
        nodes.append({'id': i, 'parent': i - 1, 'x': i, 'y': 0, **step})
    return {'version': 3, 'name': 'Parallel', 'nodes': nodes}


def photos(folder, count):
    out = []
    for k in range(count):
        path = folder / f'p{k:02}.png'
        Image.new('RGB', (200 + 10 * k, 120), (k * 9 % 256, 80, 200 - k * 5)).save(path)
        out.append((path.name, path))
    return out


def entries(result):
    with zipfile.ZipFile(result.path) as z:
        return [(i.filename, z.read(i.filename)) for i in z.infolist()]


RESIZE = chain({'type': 'size', 'w': 100, 'h': 100, 'fit': 'contain'}, {'type': 'out', 'fmt': 'webp', 'q': 80})


def test_same_results_in_the_same_order(tmp_path):
    files = photos(tmp_path, 24)
    one = entries(engine.run(RESIZE, {0: files}, tmp_path / 'one', threads=1))
    many = entries(engine.run(RESIZE, {0: files}, tmp_path / 'many', threads=8))
    assert [name for name, _ in many] == [f'p{k:02}.webp' for k in range(24)]
    assert one == many


def test_rename_and_archive_keep_the_order(tmp_path):
    files = photos(tmp_path, 12)
    graph = chain({'type': 'turn'}, {'type': 'rename', 'pattern': 'shot-{n}'}, {'type': 'archive'})
    one = entries(engine.run(graph, {0: files}, tmp_path / 'one', threads=1))
    many = entries(engine.run(graph, {0: files}, tmp_path / 'many', threads=6))
    assert [n for n, _ in many] == [f'shot-{k:03}.png' for k in range(1, 13)] and one == many


def test_pdf_pages_keep_the_order(tmp_path):
    files = []
    for k, side in enumerate((100, 200, 300)):
        w = PdfWriter()
        for _ in range(k + 1):
            w.add_blank_page(side, side)
        path = tmp_path / f'd{k}.pdf'
        with path.open('wb') as f:
            w.write(f)
        files.append((path.name, path))
    graph = chain({'type': 'pdfimg', 'dpi': 36, 'pages': ''}, {'type': 'out', 'fmt': 'png', 'q': 90})
    names = [n for n, _ in entries(engine.run(graph, {0: files}, tmp_path / 'out', threads=4))]
    assert len(names) == 6 and names[0].startswith('d0') and names[-1].startswith('d2')


def test_an_error_names_the_broken_file(tmp_path):
    files = photos(tmp_path, 10)
    broken = tmp_path / 'broken.png'
    broken.write_bytes(b'\x89PNG\r\n\x1a\n not really')
    files.insert(6, (broken.name, broken))
    with pytest.raises(Invalid) as err:
        engine.run(RESIZE, {0: files}, tmp_path / 'out', threads=4)
    assert 'broken.png' in str(err.value)
