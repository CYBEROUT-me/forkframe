"""Keeps job processes away from the server's secrets and data.

Jobs run FFmpeg, LibreOffice, Tesseract and Pillow on files from anyone. A file crafted to break one
of them should find nothing worth taking, so in each job process:

- `scrub_env` leaves only the environment the tools need: no keys, tokens, passwords or mail URLs.
- `confine` (Linux 5.13+, Landlock) lets the process read the system, but not the server's data
  folder (the database's folder) or other jobs' folders, and write only in its own job folder.

And in the server process, `protect_server` stops processes of the same user from reading its
memory and environment through /proc.

All of it is best effort: where the system does not offer it, jobs run as before.
FORKFRAME_SANDBOX=0 turns confinement off.
"""
import ctypes
import os
import sys
from pathlib import Path

# Environment names the tools and Python need; FORKFRAME_ settings that are not secrets stay too.
KEEP = {'PATH', 'HOME', 'LANG', 'LANGUAGE', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'USER', 'LOGNAME', 'SHELL',
        'PYTHONPATH', 'PYTHONHOME', 'PYTHONUNBUFFERED', 'PYTHONDONTWRITEBYTECODE', 'VIRTUAL_ENV',
        'TESSDATA_PREFIX', 'MAGICK_HOME', 'FONTCONFIG_FILE', 'FONTCONFIG_PATH', 'OMP_THREAD_LIMIT',
        'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES'}
KEEP_PREFIX = ('LC_', 'XDG_')
SECRET_WORDS = ('KEY', 'SECRET', 'TOKEN', 'PASS', 'SMTP', 'LICENSE', 'PRIVATE', 'CREDENTIAL', 'AUTH', 'COOKIE', 'DSN', 'URL')


def scrub_env(environ=os.environ):
    """Remove every variable a job does not need. Returns the names removed."""
    gone = []
    for name in list(environ):
        upper = name.upper()
        keep = upper in KEEP or upper.startswith(KEEP_PREFIX) or (
            upper.startswith('FORKFRAME_') and not any(word in upper for word in SECRET_WORDS))
        if not keep:
            del environ[name]
            gone.append(name)
    return gone


def protect_server():
    """Linux: the server's /proc entries (environment, memory) become unreadable to other processes of its user."""
    if not sys.platform.startswith('linux'):
        return False
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        return libc.prctl(4, 0, 0, 0, 0) == 0  # PR_SET_DUMPABLE = 4
    except (OSError, AttributeError):
        return False


# ---------- Landlock ----------

SYS_CREATE, SYS_ADD_RULE, SYS_RESTRICT = 444, 445, 446  # the same on x86-64 and arm64
PATH_BENEATH = 1
EXECUTE, WRITE_FILE, READ_FILE, READ_DIR = 1 << 0, 1 << 1, 1 << 2, 1 << 3
CHANGE = sum(1 << b for b in range(4, 13))  # remove and make files, folders, links, devices
REFER, TRUNCATE = 1 << 13, 1 << 14  # ABI 2 and 3
READ = EXECUTE | READ_FILE | READ_DIR


class _Ruleset(ctypes.Structure):
    _fields_ = [('handled_access_fs', ctypes.c_uint64)]


class _PathBeneath(ctypes.Structure):  # packed in the kernel: 12 bytes, no padding
    _pack_ = 1
    _layout_ = 'ms'
    _fields_ = [('allowed_access', ctypes.c_uint64), ('parent_fd', ctypes.c_int32)]


def _readable(hidden):
    """Paths to allow reading so that everything but the `hidden` folders stays readable. A folder
    that contains a hidden one cannot be allowed as a whole (that would allow what it contains), so
    its other entries are allowed one by one; files added to it later are not readable.
    Symlinks are left out: a rule on one applies to its target, which could be a hidden folder
    (or contain one). Their targets stay readable through their own paths."""
    out = []

    def visit(folder):
        try:
            entries = list(folder.iterdir())
        except OSError:
            return
        for entry in entries:
            if entry in hidden or entry.is_symlink():
                continue
            if any(entry in h.parents for h in hidden):
                visit(entry)
            else:
                out.append(entry)
    visit(Path('/'))
    return out


def landlock_abi():
    """The Landlock version this kernel offers, or 0."""
    if not sys.platform.startswith('linux'):
        return 0
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        libc.syscall.restype = ctypes.c_long
        return max(0, libc.syscall(SYS_CREATE, None, ctypes.c_size_t(0), ctypes.c_uint32(1)))
    except (OSError, AttributeError):
        return 0


def describe():
    """One line for the server log: how jobs are kept apart here."""
    if os.getenv('FORKFRAME_SANDBOX', '1') == '0':
        return 'Job sandbox: off (FORKFRAME_SANDBOX=0); jobs still get no secrets.'
    abi = landlock_abi()
    return (f'Job sandbox: Landlock ABI {abi}; jobs cannot read the data folder or other jobs.' if abi
            else 'Job sandbox: Landlock not available here; jobs get no secrets but can read files of this user.')


def confine(job_folder, hidden):
    """Restrict this process (and what it starts) to reading the system and writing `job_folder`,
    with the `hidden` folders neither readable nor writable (`job_folder` may be inside one).
    Returns True when the kernel enforces it."""
    if not sys.platform.startswith('linux') or os.getenv('FORKFRAME_SANDBOX', '1') == '0':
        return False
    job_folder = Path(job_folder).resolve()
    hidden = [Path(h).resolve() for h in hidden]
    if any(h == Path('/') or h == job_folder for h in hidden):
        return False
    try:
        libc = ctypes.CDLL(None, use_errno=True)
        syscall = libc.syscall
        syscall.restype = ctypes.c_long
        abi = syscall(SYS_CREATE, None, ctypes.c_size_t(0), ctypes.c_uint32(1))  # LANDLOCK_CREATE_RULESET_VERSION
        if abi < 1:
            return False
        write = WRITE_FILE | CHANGE | (REFER if abi >= 2 else 0) | (TRUNCATE if abi >= 3 else 0)
        attr = _Ruleset(READ | write)
        ruleset = syscall(SYS_CREATE, ctypes.byref(attr), ctypes.c_size_t(ctypes.sizeof(attr)), ctypes.c_uint32(0))
        if ruleset < 0:
            return False
        try:
            rules = [(p, READ) for p in _readable(hidden)]
            rules += [(Path('/dev'), READ | write), (job_folder, READ | write)]
            for path, access in rules:
                try:
                    fd = os.open(path, os.O_PATH | os.O_CLOEXEC)
                except OSError:
                    continue
                try:
                    # Files only take file rights; folders take all.
                    allowed = access if path.is_dir() else access & (EXECUTE | READ_FILE | WRITE_FILE | (TRUNCATE if abi >= 3 else 0))
                    rule = _PathBeneath(allowed, fd)
                    syscall(SYS_ADD_RULE, ruleset, PATH_BENEATH, ctypes.byref(rule), ctypes.c_uint32(0))
                finally:
                    os.close(fd)
            if libc.prctl(38, 1, 0, 0, 0) != 0:  # PR_SET_NO_NEW_PRIVS: required before restricting
                return False
            return syscall(SYS_RESTRICT, ruleset, ctypes.c_uint32(0)) == 0
        finally:
            os.close(ruleset)
    except (OSError, AttributeError):
        return False
