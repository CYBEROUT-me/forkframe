"""Pixel fixtures for the browser image runner (frontend/src/local/pixels.ts).

Runs forkframe.ops.images on small deterministic images and stores the inputs and the
server's outputs, so the TypeScript port can be checked byte for byte against Pillow.

    uv run python scripts/pixel_fixtures.py

writes frontend/src/local/fixtures/manifest.json and pixels.bin. pixels.bin holds raw
RGBA bytes (row-major, straight alpha); the manifest gives each image's size and offset.
tests/test_pixel_fixtures.py rebuilds both in memory and checks the committed files.
"""
import json
import random
import struct
import sys
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'src'))
from forkframe.ops import images  # noqa: E402

OUT = ROOT / 'frontend' / 'src' / 'local' / 'fixtures'


def noise(w, h, seed):
    """Random colours; alpha mixes fully transparent, opaque and partial pixels."""
    rng = random.Random(seed)
    data = bytearray()
    for _ in range(w * h):
        pick = rng.random()
        a = 0 if pick < .15 else 255 if pick < .45 else rng.randrange(1, 255)
        data += bytes((rng.randrange(256), rng.randrange(256), rng.randrange(256), a))
    return Image.frombytes('RGBA', (w, h), bytes(data))


def gradient(w, h, seed):
    """Smooth colour ramps with light noise; alpha fades left to right with a transparent band."""
    rng = random.Random(seed)
    data = bytearray()
    for y in range(h):
        for x in range(w):
            r = min(255, x * 255 // max(1, w - 1) + rng.randrange(-6, 7) % 7)
            g = y * 255 // max(1, h - 1)
            b = (x * 7 + y * 13) % 256
            a = 0 if h // 3 <= y < h // 3 + 3 else min(255, 40 + x * 230 // max(1, w - 1))
            data += bytes((r, g, b, a))
    return Image.frombytes('RGBA', (w, h), bytes(data))


def opaque(w, h, seed):
    """Opaque noise blended with a diagonal ramp."""
    rng = random.Random(seed)
    data = bytearray()
    for y in range(h):
        for x in range(w):
            base = (x + y) * 255 // (w + h - 2)
            data += bytes((min(255, base // 2 + rng.randrange(128)), rng.randrange(256), 255 - base, 255))
    return Image.frombytes('RGBA', (w, h), bytes(data))


def f32(x):
    return struct.unpack('f', struct.pack('f', x))[0]


def matrix_row(m, rgb, fused):
    """Matrix.c for one output channel, with or without fused multiply-adds (see pixels.ts)."""
    m0, m1, m2, m3 = (f32(v) for v in m)
    r, g, b = rgb
    if fused:  # m * channel and the sums are exact in double: one rounding each, like fmaf.
        acc = f32(m2 * b + f32(m0 * r + f32(m1 * g)))
    else:
        acc = f32(f32(f32(m0 * r) + f32(m1 * g)) + f32(m2 * b))
    v = f32(f32(acc + m3) + .5)
    return 0 if v <= 0 else 255 if v >= 255 else int(v)


MONO = (0.2126, 0.7152, 0.0722, 0)
SAT0 = (.213, .715, .072, 0)


def fused_matrix():
    """True when this Pillow build fuses multiply-adds in convert(matrix) (arm64 builds do)."""
    probe = Image.new('RGB', (1, 1), (12, 0, 152)).convert('RGB', SAT0 * 3).getpixel((0, 0))[0]
    assert probe in (matrix_row(SAT0, (12, 0, 152), True), matrix_row(SAT0, (12, 0, 152), False))
    return probe == matrix_row(SAT0, (12, 0, 152), True)


def ties(w, h):
    """Colours where fused and separate float rounding of 'mono' or 'sat' 0 give different results."""
    found = []
    for r in range(0, 256, 3):
        for g in range(0, 256, 5):
            for b in range(256):
                if any(matrix_row(m, (r, g, b), True) != matrix_row(m, (r, g, b), False) for m in (MONO, SAT0)):
                    found.append((r, g, b, 255 - len(found) % 3 * 60))
                    if len(found) == w * h:
                        return Image.frombytes('RGBA', (w, h), bytes(v for px in found for v in px))
    raise AssertionError


def inputs():
    return {
        'ties': ties(8, 6),
        'noise': noise(37, 23, 1),
        'ramp': gradient(48, 40, 2),
        'tall': opaque(13, 41, 3),
        'speck': noise(5, 3, 4),
        'layer': noise(37, 23, 5),
    }


def size(w, h, fit):
    return {'type': 'size', 'w': w, 'h': h, 'fit': fit}


def crop(left, top, w, h):
    return {'type': 'crop', 'left': left, 'top': top, 'w': w, 'h': h}


def cases():
    """(name, input, steps, extra) with extra 'jpeg' (flatten onto white) or 'over' (alpha_composite)."""
    out = []
    add = lambda name, src, steps, extra=None: out.append((name, src, steps, extra))
    # Resize: contain.
    for src, w, h in (('noise', 20, 20), ('noise', 60, 60), ('noise', 1, 1), ('noise', 37, 23),
                      ('noise', 4096, 7), ('noise', 36, 4096), ('ramp', 47, 39), ('ramp', 9, 31),
                      ('tall', 30, 200), ('tall', 7, 12), ('speck', 50, 50), ('speck', 2, 2)):
        add(f'contain-{src}-{w}x{h}', src, [size(w, h, 'contain')])
    # Resize: cover (ImageOps.fit, float crop box).
    for src, w, h in (('noise', 20, 20), ('noise', 50, 9), ('noise', 37, 10), ('noise', 10, 23),
                      ('noise', 37, 23), ('noise', 74, 46), ('noise', 3, 40), ('ramp', 17, 5),
                      ('ramp', 48, 40), ('ramp', 32, 32), ('ramp', 48, 20), ('ramp', 100, 7),
                      ('tall', 40, 40), ('tall', 1, 1), ('tall', 13, 5), ('tall', 2, 90),
                      ('speck', 1, 7), ('speck', 11, 3)):
        add(f'cover-{src}-{w}x{h}', src, [size(w, h, 'cover')])
    # Crop.
    for src, box in (('noise', (0, 0, 100, 100)), ('noise', (99, 99, 1, 1)), ('noise', (33.3, 12.5, 50, 60.1)),
                     ('ramp', (0, 50, 100, 50)), ('ramp', (12.34, 0, 1, 1)), ('tall', (50, 2.5, 50, 97.5))):
        add('crop-' + src + '-' + '-'.join(str(v) for v in box), src, [crop(*box)])
    for src in ('noise', 'tall'):
        add(f'turn-{src}', src, [{'type': 'turn'}])
        add(f'flip-{src}', src, [{'type': 'flip'}])
        add(f'mono-{src}', src, [{'type': 'mono'}])
        add(f'invert-{src}', src, [{'type': 'invert'}])
    add('turn3-noise', 'noise', [{'type': 'turn'}] * 3)
    add('mono-ramp', 'ramp', [{'type': 'mono'}])
    for kind in ('bright', 'contrast', 'sat'):
        for amount in (0, 37, 100, 163, 200):
            add(f'{kind}-{amount}', 'noise', [{'type': kind, 'amount': amount}])
    for amount in (0, 37, 163):
        add(f'sat-ties-{amount}', 'ties', [{'type': 'sat', 'amount': amount}])
    add('mono-ties', 'ties', [{'type': 'mono'}])
    add('sat-ramp-163', 'ramp', [{'type': 'sat', 'amount': 163}])
    add('contrast-ramp-51', 'ramp', [{'type': 'contrast', 'amount': 51}])
    for src, color in (('noise', '#3366cc'), ('noise', '#ffffff'), ('ramp', '#000000'), ('ramp', '#a1b2c3')):
        add(f'bg-{src}-{color[1:]}', src, [{'type': 'bg', 'color': color}])
    for src, radius in (('noise', 1), ('noise', 3), ('noise', 10), ('noise', 40), ('ramp', 3),
                        ('ramp', 17), ('tall', 2), ('tall', 40), ('speck', 1), ('speck', 100)):
        add(f'blur-{src}-{radius}', src, [{'type': 'blur', 'radius': radius}])
    for src in ('noise', 'ramp', 'tall'):
        for amount in (0, 50, 200):
            add(f'sharpen-{src}-{amount}', src, [{'type': 'sharpen', 'amount': amount}])
    add('sharpen-speck-150', 'speck', [{'type': 'sharpen', 'amount': 150}])
    # Chains.
    add('chain-crop-cover-sharpen-bg', 'ramp',
        [crop(10, 5, 80, 70), size(23, 17, 'cover'), {'type': 'sharpen', 'amount': 120}, {'type': 'bg', 'color': '#204060'}])
    add('chain-turn-blur-mono-contrast', 'noise',
        [{'type': 'turn'}, {'type': 'blur', 'radius': 2}, {'type': 'mono'}, {'type': 'contrast', 'amount': 140}])
    add('chain-contain-sat-flip-bright', 'tall',
        [size(25, 60, 'contain'), {'type': 'sat', 'amount': 180}, {'type': 'flip'}, {'type': 'bright', 'amount': 90}])
    add('chain-cover-cover', 'noise', [size(30, 30, 'cover'), size(11, 19, 'cover'), {'type': 'invert'}])
    # JPEG flattening onto white.
    add('jpeg-noise', 'noise', [], 'jpeg')
    add('jpeg-ramp', 'ramp', [], 'jpeg')
    add('jpeg-chain', 'noise', [{'type': 'blur', 'radius': 1}, size(30, 12, 'cover')], 'jpeg')
    # Image.alpha_composite of two semi-transparent images (the watermark layer is composited this way).
    add('over-noise-layer', 'noise', [], 'over:layer')
    add('over-layer-noise', 'layer', [], 'over:noise')
    return out


def build():
    """Return (manifest bytes, pixel bytes)."""
    blob = bytearray()

    def put(image):
        assert image.mode in ('RGBA', 'RGB')
        offset = len(blob)
        blob.extend(image.convert('RGBA').tobytes() if image.mode == 'RGB' else image.tobytes())
        return {'w': image.width, 'h': image.height, 'offset': offset}

    sources = inputs()
    manifest = {'fused_matrix': fused_matrix(), 'inputs': {name: put(image) for name, image in sources.items()}, 'cases': []}
    for name, src, steps, extra in cases():
        out = images.apply(sources[src], steps)
        if extra == 'jpeg':
            # Same as images.encode before saving a JPEG.
            flat = Image.new('RGB', out.size, 'white')
            flat.paste(out, mask=out.getchannel('A'))
            out = flat
        elif extra and extra.startswith('over:'):
            out = Image.alpha_composite(out, sources[extra[5:]])
        manifest['cases'].append({'name': name, 'input': src, 'steps': steps, 'extra': extra, **put(out)})
    text = json.dumps(manifest, indent=1, sort_keys=True) + '\n'
    return text.encode(), bytes(blob)


def main():
    manifest, blob = build()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / 'manifest.json').write_bytes(manifest)
    (OUT / 'pixels.bin').write_bytes(blob)
    print(f'{len(json.loads(manifest)["cases"])} cases, {len(blob) + len(manifest)} bytes')


if __name__ == '__main__':
    main()
