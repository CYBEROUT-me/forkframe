"""External programs used by document steps: Tesseract, LibreOffice and Ghostscript.

Each runs as a separate process with a time limit. A missing program gives a
message that names it, so that the person running the server knows what to install.
"""
import glob
import os
import shutil
import subprocess

PROGRAMS = {
    'tesseract': ('FORKFRAME_TESSERACT', ('tesseract',), (r'C:\Program Files\Tesseract-OCR\tesseract.exe',)),
    'soffice': ('FORKFRAME_SOFFICE', ('soffice', 'libreoffice'), (r'C:\Program Files\LibreOffice\program\soffice.exe',)),
    'gs': ('FORKFRAME_GHOSTSCRIPT', ('gs', 'gswin64c', 'gswin32c'), (r'C:\Program Files\gs\gs*\bin\gswin64c.exe',)),
}
NAMES = {'tesseract': 'Tesseract', 'soffice': 'LibreOffice', 'gs': 'Ghostscript'}


def find(key):
    """Path of a program: its environment variable, then PATH, then the usual place on Windows."""
    env, names, places = PROGRAMS[key]
    if os.environ.get(env):
        return os.environ[env]
    for name in names:
        if path := shutil.which(name):
            return path
    for pattern in places:
        if found := sorted(glob.glob(pattern)):
            return found[-1]
    return None


def need(key, purpose):
    path = find(key)
    if not path:
        raise ValueError(f'{purpose} needs {NAMES[key]} on the server. See the user guide.')
    return path


def run(args, timeout, purpose, **options):
    """Run a program. A timeout or a failure becomes a ValueError the person can read."""
    try:
        result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), **options)
    except subprocess.TimeoutExpired:
        raise ValueError(f'{purpose} took longer than {timeout // 60} minutes for one file.')
    if result.returncode:
        raise ValueError(f'{purpose} failed.')
    return result
