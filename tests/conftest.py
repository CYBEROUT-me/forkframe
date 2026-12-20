import os
import tempfile

import pytest

# Keep the workspace database of the test run out of the user's ~/.forkframe.
os.environ.setdefault('FORKFRAME_DB', os.path.join(tempfile.mkdtemp(prefix='forkframe-tests-'), 'forkframe.sqlite3'))


def pytest_sessionstart(session):
    from forkframe.app import STATIC
    if not (STATIC / 'editor.html').is_file():
        pytest.exit('Build the frontend first: npm --prefix frontend ci && npm --prefix frontend run build', returncode=2)
