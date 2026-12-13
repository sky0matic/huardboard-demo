"""Static server for the demo and its tests (stdlib only).

    python3 tests/serve.py [--host 127.0.0.1] [--port 8770]

Serves the repo folder. POST /result stores a test run's JSON in tests/last-result.json
(tests/index.html posts there), so a headless browser run can be read from the shell.
"""
import argparse
import functools
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".mjs": "text/javascript",
                      ".wasm": "application/wasm", ".onnx": "application/octet-stream"}

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        # cross-origin isolation, as coi-serviceworker.js provides on GitHub Pages: wasm threads
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        super().end_headers()

    def do_POST(self):
        if self.path != "/result":
            return self.send_error(404)
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        json.loads(body)
        (ROOT / "tests" / "last-result.json").write_bytes(body)
        self.send_response(204)
        self.end_headers()

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8770)
    a = ap.parse_args()
    httpd = ThreadingHTTPServer((a.host, a.port), functools.partial(Handler, directory=str(ROOT)))
    print(f"serving {ROOT} on http://{a.host}:{a.port}/", flush=True)
    httpd.serve_forever()
