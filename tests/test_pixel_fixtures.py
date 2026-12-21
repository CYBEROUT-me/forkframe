"""The committed pixel fixtures of the browser runner (frontend/src/local/fixtures) still match
forkframe.ops.images and the installed Pillow. Regenerate with: uv run python scripts/pixel_fixtures.py
"""
import importlib.util
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('pixel_fixtures', ROOT / 'scripts' / 'pixel_fixtures.py')
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)

MATRIX_STEPS = {'sat', 'mono'}


def pixels(manifest, blob, entry):
    n = entry['w'] * entry['h'] * 4
    return entry['w'], entry['h'], blob[entry['offset']:entry['offset'] + n]


def test_pixel_fixtures_are_current():
    manifest_bytes, blob = fixtures.build()
    committed_manifest = (fixtures.OUT / 'manifest.json').read_bytes()
    committed_blob = (fixtures.OUT / 'pixels.bin').read_bytes()
    if manifest_bytes == committed_manifest and blob == committed_blob:
        return
    fresh, old = json.loads(manifest_bytes), json.loads(committed_manifest)
    same_rounding = fresh['fused_matrix'] == old['fused_matrix']
    assert [c['name'] for c in fresh['cases']] == [c['name'] for c in old['cases']], 'cases changed: regenerate'
    for name in fresh['inputs']:
        assert pixels(fresh, blob, fresh['inputs'][name]) == pixels(old, committed_blob, old['inputs'][name]), name
    for new, was in zip(fresh['cases'], old['cases']):
        if not same_rounding and MATRIX_STEPS & {s['type'] for s in new['steps']}:
            # This Pillow build rounds convert(matrix) differently from the one that made the
            # fixtures (fused multiply-adds or not; pixels.ts setFusedMatrix covers both).
            continue
        assert new['steps'] == was['steps'] and new['extra'] == was['extra'], new['name']
        assert pixels(fresh, blob, new) == pixels(old, committed_blob, was), f"{new['name']} differs from the server"
    if same_rounding:
        raise AssertionError('fixture layout changed: regenerate with scripts/pixel_fixtures.py')
