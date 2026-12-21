"""Security headers on every response of the server and the shop, and HEAD on a few safe pages.

- No other site may show these pages in a frame (clickjacking of sign-in and account buttons).
- Browsers must not guess content types, and get only the origin as referrer.
- Over HTTPS (`https`), browsers keep to HTTPS for a year.
- HEAD on `head_paths` (health checks, pages) answers like GET without a body, for uptime monitors
  and link checkers. Other paths keep refusing HEAD: some GETs have effects (a result is deleted
  once downloaded), and a HEAD must never trigger them.
"""

HEADERS = [
    (b'x-content-type-options', b'nosniff'),
    (b'x-frame-options', b'DENY'),
    (b'referrer-policy', b'strict-origin-when-cross-origin'),
    (b'permissions-policy', b'camera=(), microphone=(), geolocation=()'),
]
# Only the parts that cannot break the pages' own scripts: framing, plugins and <base>.
POLICY = b"frame-ancestors 'none'; object-src 'none'; base-uri 'self'"
HSTS = (b'strict-transport-security', b'max-age=31536000')


class SecurityHeaders:
    def __init__(self, app, https=False, head_paths=()):
        self.app, self.https, self.head_paths = app, https, frozenset(head_paths)

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        head = scope['method'] == 'HEAD' and scope['path'] in self.head_paths
        if head:
            scope = dict(scope, method='GET')

        async def sending(message):
            if message['type'] == 'http.response.start':
                headers = list(message.get('headers', []))
                names = {k.lower() for k, _ in headers}
                extra = HEADERS + [HSTS] * self.https
                headers += [(k, v) for k, v in extra if k not in names]
                if b'content-security-policy' not in names:
                    headers.append((b'content-security-policy', POLICY))
                message = dict(message, headers=headers)
            elif head and message['type'] == 'http.response.body':
                message = dict(message, body=b'')
            await send(message)

        await self.app(scope, receive, sending)
