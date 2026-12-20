"""Crop: percent of the image at that step, validated alike by the graph and the image API."""
import io
import zipfile

import pytest
from PIL import Image

from forkframe import engine
from forkframe.graph import Invalid, validate
from forkframe.ops.images import crop_box, render


def png(size=(240, 160)):
    im = Image.new('RGB', size)
    im.putdata([(x % 256, y % 256, 90) for y in range(size[1]) for x in range(size[0])])
    buf = io.BytesIO()
    im.save(buf, 'PNG')
    return buf.getvalue()


def graph(*steps):
    nodes = [{'id': 0, 'type': 'src', 'x': 0, 'y': 0}]
    for i, step in enumerate(steps, 1):
        nodes.append({'id': i, 'parent': i - 1, 'x': 0, 'y': 0, **step})
    return {'version': 3, 'name': 'Crop', 'nodes': nodes}


def crop(**box):
    return {'type': 'crop', **{'left': 0, 'top': 0, 'w': 100, 'h': 100, **box}}


OUT = {'type': 'out', 'fmt': 'png', 'q': 90}


def test_box_rounds_half_up_and_stays_inside():
    assert crop_box(240, 160, crop(left=10, top=12.5, w=50, h=50)) == (24, 20, 144, 100)
    assert crop_box(240, 160, crop()) == (0, 0, 240, 160)
    # 0.5 rounds up (Python's round() would round 2.5 down to 2).
    assert crop_box(50, 50, crop(left=5, top=5, w=10, h=10)) == (3, 3, 8, 8)
    # Tiny images still give at least one pixel, inside the image.
    assert crop_box(10, 10, crop(left=33, w=1, h=1)) == (3, 0, 4, 1)
    assert crop_box(10, 10, crop(left=99, top=99, w=1, h=1)) == (9, 9, 10, 10)
    assert crop_box(1, 1, crop(left=50, top=50, w=50, h=50)) == (0, 0, 1, 1)


@pytest.mark.parametrize('box', [
    dict(left=-1), dict(top=100.5), dict(w=0.5), dict(h=0), dict(w=101), dict(left=10, w=95), dict(top=1, h=100),
    dict(left='5'), dict(w=True), dict(h=float('nan')), dict(left=float('inf')), dict(w=None),
])
def test_invalid_crops_are_refused(box):
    with pytest.raises(Invalid):
        validate(graph(crop(**box), OUT))
    with pytest.raises((ValueError, KeyError, TypeError)):
        render(png(), [{'fmt': 'png', 'q': 90, 'steps': [crop(**box)]}])


def test_crop_follows_earlier_steps(tmp_path):
    data = png()
    (tmp_path / 'in').mkdir()
    (tmp_path / 'in' / 'g.png').write_bytes(data)
    g = graph(crop(left=10, top=12.5, w=50, h=50), OUT)
    assert validate(g)['nodes'][1]['left'] == 10
    validate(graph(crop(left=33.3, top=0.25, w=66.7, h=99.75), OUT))  # fractions, edges at 100 %
    result = engine.run(g, {0: [('g.png', tmp_path / 'in' / 'g.png')]}, tmp_path / 'work', True)
    out = Image.open(result.path).convert('RGB')
    assert out.size == (120, 80)
    assert out.getpixel((0, 0)) == (24, 20, 90) and out.getpixel((119, 79)) == (143, 99, 90)
    # After a turn the percentages apply to the turned image (160 × 240).
    turned = engine.run(graph({'type': 'turn'}, crop(w=50, h=25), OUT), {0: [('g.png', tmp_path / 'in' / 'g.png')]},
                        tmp_path / 'work2', True)
    assert Image.open(turned.path).size == (80, 60)
    # The image API runs the same step.
    zipped = render(data, [{'fmt': 'png', 'q': 90, 'steps': [crop(left=50, top=50, w=50, h=50)]}])
    with zipfile.ZipFile(io.BytesIO(zipped)) as z:
        assert Image.open(io.BytesIO(z.read(z.namelist()[0]))).size == (120, 80)
