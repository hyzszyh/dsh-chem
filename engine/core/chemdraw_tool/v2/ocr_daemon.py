"""Keep one OCR reader resident so the second picture is fast.

Measured on this host: importing DECIMER costs ~60 s (TensorFlow + 298 MB of
weights), then each image costs ~2-3 s. Spawning the worker per call makes every
picture look like a one-minute operation -- that is exactly what the panel and
the tool output showed. This daemon pays the load once and answers over loopback
HTTP; ``ocr.py`` starts it on demand and silently falls back to the one-shot
worker when the daemon is not running.

    <engine python> ocr_daemon.py --engine decimer --port 37390 --idle 1800

Protocol (JSON, 127.0.0.1 only):

    GET  /health              -> {"ok":true,"engine":"decimer","loaded":true,...}
    POST /read {"image":"..."} -> {"ok":true,"smiles":"...","engine":"...","ms":2.1}

The daemon exits by itself after ``--idle`` seconds without a request, so a
forgotten process cannot hold 300 MB of weights forever.
"""

import argparse
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from ocr_workers import decimer_one, load_molscribe, molscribe_one  # noqa: E402

LOCK = threading.Lock()
STATE = {"engine": "", "loaded": False, "calls": 0, "last": time.time()}
NET = None


def read_one(image: str, hand_drawn: bool = False) -> dict:
    if NET is not None:
        return molscribe_one(NET, image)
    return decimer_one(image, hand_drawn=hand_drawn)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # keep stdout clean for the ready line
        pass

    def _send(self, code: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802 - http.server naming
        if self.path.startswith("/health"):
            self._send(200, {"ok": True, "engine": STATE["engine"],
                             "loaded": STATE["loaded"], "calls": STATE["calls"],
                             "pid": os.getpid()})
        else:
            self._send(404, {"ok": False, "error": "not found"})

    def do_POST(self):  # noqa: N802 - http.server naming
        if not self.path.startswith("/read"):
            self._send(404, {"ok": False, "error": "not found"})
            return
        length = int(self.headers.get("content-length") or 0)
        try:
            payload = json.loads(self.rfile.read(length) or b"{}")
        except Exception as exc:
            self._send(400, {"ok": False, "error": str(exc)[:200]})
            return
        image = str(payload.get("image") or "")
        if not image or not os.path.isfile(image):
            self._send(400, {"ok": False, "error": "no such image: %s" % image})
            return
        started = time.perf_counter()
        try:
            with LOCK:  # the model is not re-entrant
                result = read_one(image, hand_drawn=bool(payload.get("hand_drawn")))
            STATE["calls"] += 1
            STATE["last"] = time.time()
            result.update({"ok": True, "engine": STATE["engine"],
                           "ms": round((time.perf_counter() - started) * 1000, 1)})
            self._send(200, result)
        except Exception as exc:
            self._send(500, {"ok": False,
                             "error": "%s: %s" % (type(exc).__name__, exc)})


def main() -> int:
    parser = argparse.ArgumentParser(description="resident OCR reader")
    parser.add_argument("--engine", required=True, choices=["decimer", "molscribe"])
    parser.add_argument("--port", type=int, default=37390)
    parser.add_argument("--model", default="")
    parser.add_argument("--device", default="cpu")
    parser.add_argument("--idle", type=int, default=1800)
    parser.add_argument("--state", default="",
                        help="write {port,pid,engine} here once the model is loaded")
    args = parser.parse_args()

    global NET
    STATE["engine"] = args.engine
    if args.engine == "molscribe":
        NET = load_molscribe(args.model, args.device)
    else:
        # Importing DECIMER loads the weights; do it here, once.
        from DECIMER import predict_SMILES  # noqa: F401
    STATE["loaded"] = True

    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)

    def watchdog() -> None:
        while True:
            time.sleep(30)
            if args.idle and time.time() - STATE["last"] > args.idle:
                server.shutdown()
                return

    threading.Thread(target=watchdog, daemon=True).start()
    if args.state:
        try:
            with open(args.state, "w", encoding="utf-8") as stream:
                json.dump({"port": server.server_address[1], "pid": os.getpid(),
                           "engine": args.engine, "at": time.time()}, stream)
        except Exception:
            pass  # the health probe still works; only discovery gets slower
    # One line on stdout so the parent knows the real port and that the model is up.
    # Started through pythonw there is no console; if the launcher forgot to redirect
    # stdout this print would be an AttributeError on None and kill the daemon before
    # it ever served -- losing the ready line must not lose the reader.
    try:
        print(json.dumps({"ok": True, "port": server.server_address[1],
                          "engine": args.engine, "pid": os.getpid()}), flush=True)
    except Exception:
        pass
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
