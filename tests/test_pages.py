"""PDF pages (keep, reorder, rotate) and animated GIF from the video output."""
import io
import shutil
import subprocess

import pytest
from PIL import Image
from pypdf import PdfReader, PdfWriter

from forkframe.graph import Invalid, validate
from test_engine import graph, node, run


def pdf(pages=4):
    """Page n is n*100 points wide, so the order shows in the output."""
    w = PdfWriter()
    for n in range(1, pages + 1):
        w.add_blank_page(n * 100, 200)
    buf = io.BytesIO()
    w.write(buf)
    return buf.getvalue()


def pages(tmp_path, keep='', rotate=0, name='doc.pdf'):
    tmp_path.mkdir(exist_ok=True)
    result = run(tmp_path, graph(node(1, 'pages', keep=keep, rotate=rotate), node(2, 'archive', 1)), [(name, pdf())], single=True)
    assert result.name == name.rsplit('.', 1)[0] + '.pdf' and result.mime == 'application/pdf'
    return PdfReader(result.path).pages


def widths(found):
    return [int(p.mediabox.width) // 100 for p in found]


def test_keep_reorder_and_reverse(tmp_path):
    for k, (keep, order) in enumerate([('', [1, 2, 3, 4]), ('2, 4', [2, 4]), ('3,1,2', [3, 1, 2]), ('3-1', [3, 2, 1]),
                                       ('4-3, 1, 1', [4, 3, 1, 1]), (' 2 - 3 ', [2, 3])]):
        assert widths(pages(tmp_path / str(k), keep)) == order, keep


def test_rotate_sets_rotate_on_every_kept_page(tmp_path):
    found = pages(tmp_path, '1, 3', 90)
    assert [p.get('/Rotate') for p in found] == [90, 90] and widths(found) == [1, 3]
    assert [p.get('/Rotate', 0) for p in pages(tmp_path / 'none', '', 0)] == [0, 0, 0, 0]


def test_missing_page_is_a_clear_error(tmp_path):
    with pytest.raises(Invalid, match='This PDF has 4 pages; page 7 does not exist.') as exc:
        pages(tmp_path, '1, 7')
    assert exc.value.node == 1
    with pytest.raises(Invalid, match='page 9 does not exist'):
        pages(tmp_path / 'b', '9-1')


def test_validation_of_pages_and_gif():
    ok = dict(keep='3, 1-2', rotate=270)
    assert validate(graph(node(1, 'pages', **ok), node(2, 'archive', 1)))
    for bad in (dict(ok, rotate=45), dict(ok, rotate=90.0), dict(ok, rotate=False), dict(ok, rotate='90'),
                dict(ok, keep='odd'), dict(ok, keep='1;2'), dict(ok, keep='1,' * 51), {'rotate': 0}):
        with pytest.raises(Invalid) as exc:
            validate(graph(node(1, 'pages', **bad), node(2, 'archive', 1)))
        assert exc.value.node == 1, bad
    with pytest.raises(Invalid):   # PDF pages takes only PDF
        validate(graph(node(1, 'size', w=10, h=10, fit='cover'), node(2, 'pages', 1, keep='', rotate=0)))
    video = dict(start=0, end=0, width=0, crf=23, volume=100, normalize=False, mute=False)
    assert validate(graph(node(1, 'video', fmt='gif', **video)))
    with pytest.raises(Invalid):
        validate(graph(node(1, 'audio', fmt='gif', **video)))


@pytest.mark.skipif(not shutil.which('ffmpeg'), reason='FFmpeg is not installed')
def test_video_to_animated_gif(tmp_path):
    clip = tmp_path / 'clip.mp4'
    subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=25', '-f', 'lavfi', '-i', 'sine',
                    '-t', '2', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', str(clip)], check=True)
    video = dict(start=0.5, end=1.5, crf=23, volume=100, normalize=False, mute=False)
    for k, (width, size) in enumerate([(0, (480, 270)), (320, (320, 180))]):
        g = graph(node(1, 'video', fmt='gif', width=width, **video))
        (tmp_path / str(k)).mkdir()
        result = run(tmp_path / str(k), g, [('clip.mp4', clip.read_bytes())], single=True)
        assert result.name == 'clip.gif' and result.mime == 'image/gif'
        with Image.open(result.path) as im:
            assert im.format == 'GIF' and im.size == size and im.n_frames > 1, (width, im.n_frames)
