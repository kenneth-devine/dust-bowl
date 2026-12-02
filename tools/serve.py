#!/usr/bin/env python3
"""Serve the game for local development with browser caching turned off, so a plain
reload always picks up edited files (python3 -m http.server lets the browser keep old
JS modules). Stdlib only, no build step.

    python3 tools/serve.py          # http://localhost:8765/
    python3 tools/serve.py 9000     # another port
"""
import http.server, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class NoCache(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, must-revalidate')
        self.send_header('Expires', '0')
        super().end_headers()

    def send_head(self):   # never answer 304 from If-Modified-Since: always send the current file
        if 'If-Modified-Since' in self.headers: del self.headers['If-Modified-Since']
        return super().send_head()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    print(f'Dustline: http://localhost:{port}/  (no caching, Ctrl+C to stop)')
    http.server.ThreadingHTTPServer(('', port), NoCache).serve_forever()
