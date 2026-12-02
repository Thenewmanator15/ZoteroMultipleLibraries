"""Minimal WebDAV test server (Python standard library only) for the smoke tests.

The macOS Apache server in tools/webdav-server.sh does the same job; this one
runs anywhere Python 3 does (used on Windows). 127.0.0.1 only, Basic auth with
the throwaway test credentials the tests use (zml / zml-test-password).

Usage: python davserver.py <root dir> [port] [--delay-ms N]
  --delay-ms N   wait N ms before answering each request (a slow server)
"""
import base64, email.utils, os, shutil, sys, time, urllib.parse
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

args = [a for a in sys.argv[1:]]
DELAY = 0.0
if "--delay-ms" in args:
    i = args.index("--delay-ms")
    DELAY = int(args[i + 1]) / 1000.0
    del args[i:i + 2]
ROOT = os.path.abspath(args[0])
PORT = int(args[1]) if len(args) > 1 else 8089
AUTH = "Basic " + base64.b64encode(b"zml:zml-test-password").decode()
os.makedirs(ROOT, exist_ok=True)


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.command, self.path))

    def _path(self):
        rel = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path).lstrip("/")
        p = os.path.abspath(os.path.join(ROOT, rel))
        if not (p == ROOT or p.startswith(ROOT + os.sep)):
            raise PermissionError
        return p

    def _send(self, code, body=b"", ctype="text/plain", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def _auth(self):
        if self.headers.get("Authorization") != AUTH:
            self._body()
            self._send(401, b"auth", extra={"WWW-Authenticate": 'Basic realm="zml-test"'})
            return False
        return True

    def handle_one(self, fn):
        if DELAY:
            time.sleep(DELAY)
        if not self._auth():
            return
        try:
            fn(self._path())
        except PermissionError:
            self._send(403)

    def do_OPTIONS(self):
        self._body()
        self._send(200, extra={"DAV": "1,2", "Allow": "OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL, MOVE"})

    def do_GET(self):
        def f(p):
            if os.path.isfile(p):
                with open(p, "rb") as fh:
                    self._send(200, fh.read(), "application/octet-stream")
            elif os.path.isdir(p):
                self._send(200, b"dir")
            else:
                self._send(404)
        self.handle_one(f)

    do_HEAD = do_GET

    def do_PUT(self):
        def f(p):
            data = self._body()
            if not os.path.isdir(os.path.dirname(p)):
                return self._send(409)
            existed = os.path.exists(p)
            with open(p, "wb") as fh:
                fh.write(data)
            self._send(204 if existed else 201)
        self.handle_one(f)

    def do_DELETE(self):
        def f(p):
            self._body()
            if os.path.isdir(p):
                shutil.rmtree(p)
            elif os.path.isfile(p):
                os.remove(p)
            else:
                return self._send(404)
            self._send(204)
        self.handle_one(f)

    def do_MKCOL(self):
        def f(p):
            self._body()
            if os.path.exists(p):
                return self._send(405)
            if not os.path.isdir(os.path.dirname(p)):
                return self._send(409)
            os.mkdir(p)
            self._send(201)
        self.handle_one(f)

    def do_MOVE(self):
        def f(p):
            self._body()
            dest = urllib.parse.urlsplit(self.headers.get("Destination", "")).path
            self.path = dest
            d = self._path()
            if not os.path.exists(p):
                return self._send(404)
            os.replace(p, d)
            self._send(201)
        self.handle_one(f)

    def do_PROPFIND(self):
        def f(p):
            self._body()
            if not os.path.exists(p):
                return self._send(404)
            href = urllib.parse.urlsplit(self.path).path
            entries = [(href, p)]
            if os.path.isdir(p) and self.headers.get("Depth", "1") != "0":
                base = href if href.endswith("/") else href + "/"
                for name in sorted(os.listdir(p)):
                    q = os.path.join(p, name)
                    entries.append((base + urllib.parse.quote(name) + ("/" if os.path.isdir(q) else ""), q))
            parts = ['<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">']
            for h, q in entries:
                st = os.stat(q)
                lm = email.utils.formatdate(st.st_mtime, usegmt=True)
                if os.path.isdir(q):
                    props = "<D:resourcetype><D:collection/></D:resourcetype>"
                else:
                    props = "<D:resourcetype/><D:getcontentlength>%d</D:getcontentlength>" % st.st_size
                parts.append("<D:response><D:href>%s</D:href><D:propstat><D:prop>%s<D:getlastmodified>%s</D:getlastmodified></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>" % (h, props, lm))
            parts.append("</D:multistatus>")
            self._send(207, "".join(parts).encode(), 'application/xml; charset="utf-8"')
        self.handle_one(f)


if __name__ == "__main__":
    print("WebDAV test server on http://127.0.0.1:%d/ root %s delay %d ms" % (PORT, ROOT, DELAY * 1000), flush=True)
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
