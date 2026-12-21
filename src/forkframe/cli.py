"""The forkframe command: check the environment, start the server, open the browser."""
import argparse
import json
import os
import platform
import shutil
import socket
import sys
import urllib.request
import webbrowser

from . import __version__, config

FFMPEG_HINT = {
    'Windows': 'winget install Gyan.FFmpeg',
    'Darwin': 'brew install ffmpeg',
}.get(platform.system(), 'sudo apt install ffmpeg')


def doctor():
    """Return warnings about optional tools. Forkframe still starts without them."""
    notes = []
    missing = [tool for tool in ('ffmpeg', 'ffprobe') if not shutil.which(tool)]
    if missing:
        notes.append(f"{' and '.join(missing)} not found: video and audio nodes will fail. Install with: {FFMPEG_HINT}")
    from .ops import register_heif
    if not register_heif():
        notes.append('pillow-heif not installed: HEIC photos cannot be opened.')
    from .app import STATIC
    if not (STATIC / 'editor.html').is_file():
        notes.append('The web interface is not built. Run: npm --prefix frontend ci && npm --prefix frontend run build')
    return notes


def running(port):
    """True when a Forkframe server already answers on this local port."""
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/healthz', timeout=1) as res:
            return json.load(res).get('app') == 'forkframe'
    except (OSError, ValueError):
        return False


def bind(host, port):
    """Open the listening socket ourselves so a busy port fails before startup.

    On Windows SO_REUSEADDR would let a second process take a port that is already in use.
    """
    family = socket.AF_INET6 if ':' in host else socket.AF_INET
    sock = socket.socket(family, socket.SOCK_STREAM)
    if os.name != 'nt':
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        sock.bind((host, port))
        # Listen now: connections made before uvicorn starts wait in the backlog instead of being refused.
        sock.listen(2048)
    except OSError:
        sock.close()
        raise
    return sock


def serve(app, sock, log_level):
    import uvicorn
    server = uvicorn.Server(uvicorn.Config(app, log_level=log_level, timeout_graceful_shutdown=3))
    server.run(sockets=[sock])


def manage_keys(argv):
    """forkframe key add NAME | list | remove NAME"""
    from datetime import datetime

    import getpass

    from . import audit, store
    from .app import EE
    if EE:
        try:
            EE.org.setup()  # organization servers log key changes
        except RuntimeError as exc:
            sys.exit(f'forkframe: {exc}')
    actor = 'cli:' + getpass.getuser()
    parser = argparse.ArgumentParser(prog='forkframe key', description='API keys for scripts and other systems.')
    sub = parser.add_subparsers(dest='action', required=True)
    sub.add_parser('add', help='create a key and print it once').add_argument('name')
    sub.add_parser('list', help='show key names and when they were last used')
    sub.add_parser('remove', help='revoke a key').add_argument('name')
    args = parser.parse_args(argv)
    if args.action == 'add':
        try:
            key = store.add_key(args.name)
        except ValueError as exc:
            parser.exit(1, f'forkframe: {exc}\n')
        audit.record(actor, 'key.add', args.name)
        print(key)
        print('Keep it secret: it is shown only now. Send it as "Authorization: Bearer <key>".', file=sys.stderr)
    elif args.action == 'list':
        def when(t):
            return datetime.fromtimestamp(t).strftime('%Y-%m-%d %H:%M') if t else 'never'
        for row in store.keys():
            print(f"{row['name']:<40} created {when(row['created'])}  last used {when(row['used'])}")
    elif not store.remove_key(args.name):
        parser.exit(1, f'forkframe: no key named {args.name}\n')
    else:
        audit.record(actor, 'key.remove', args.name)
        print(f'Removed {args.name}.')


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if argv[:1] == ['key']:
        return manage_keys(argv[1:])
    if argv[:1] in (['user'], ['license']):
        from .app import EE
        if EE is None:
            sys.exit('forkframe: users and licenses need the Business edition.')
        return EE.cli(argv if argv[0] == 'license' else argv[1:])
    parser = argparse.ArgumentParser(prog='forkframe', description='Visual workflows for images, media, PDFs and file batches.')
    parser.add_argument('--host', help=f'interface to listen on (default {config.HOST})')
    parser.add_argument('--port', type=int, help=f'port to listen on (default {config.PORT}, 0 picks a free one)')
    parser.add_argument('--no-browser', action='store_true', help='do not open the browser')
    parser.add_argument('--log-level', choices=['warning', 'info', 'debug'],
                        help='server log detail; info adds one line per request (default: info on Railway, otherwise warning)')
    parser.add_argument('--version', action='version', version=f'forkframe {__version__}')
    parser.epilog = ('API keys: forkframe key add NAME | list | remove NAME. '
                     'Organization servers: forkframe user add EMAIL --role admin | list | role | disable | enable; forkframe license')
    args = parser.parse_args(argv)

    from .app import EE
    try:
        # A license only counts with the Business code installed; it is checked in full when the app starts.
        config.check_config(organization=bool(EE and os.getenv('FORKFRAME_LICENSE', '').strip()), cloud=bool(EE and config.CLOUD))
    except RuntimeError as exc:
        parser.exit(2, f'forkframe: {exc}\n')
    for note in doctor():
        print(f'! {note}', file=sys.stderr)

    from .app import EDITION, create_app
    host = args.host or config.HOST
    port = config.PORT if args.port is None else args.port
    browse = not args.no_browser and not config.RAILWAY
    if port and running(port):
        print(f'Forkframe is already running at http://127.0.0.1:{port}', flush=True)
        if browse:
            webbrowser.open(f'http://127.0.0.1:{port}/start')
        return
    try:
        sock = bind(host, port)
    except OSError:
        if args.port is not None:
            parser.exit(1, f'forkframe: port {port} is busy. Choose another with --port.\n')
        sock = bind(host, 0)
    try:
        app = create_app()
    except RuntimeError as exc:
        sock.close()
        parser.exit(2, f'forkframe: {exc}\n')

    port = sock.getsockname()[1]
    local = '127.0.0.1' if host in ('0.0.0.0', '', '::') else host
    # The first line ends with the port so scripts and tests can read it.
    print(f'Forkframe {__version__} ({EDITION}) at http://{local}:{port}', flush=True)
    print('Press Ctrl+C to stop.', flush=True)
    if browse:
        webbrowser.open(f'http://{local}:{port}/start')
    if app.state.backup:
        from . import backup
        backup.start(app.state.backup, 'FORKFRAME')
    try:
        serve(app, sock, args.log_level or ('info' if config.RAILWAY else 'warning'))
    except KeyboardInterrupt:
        pass
    print('Stopped.')


if __name__ == '__main__':
    main()
