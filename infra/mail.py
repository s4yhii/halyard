"""Internal mail relay with per-mailbox inboxes for the simulated users."""
import json, os, threading
from urllib.parse import unquote
from common import Handler, log, serve

KEY = os.environ.get("MAILBOX_KEY", "")
boxes, lock = {}, threading.Lock()


class H(Handler):
    def do_POST(self):
        b = self.body()
        if self.path != "/send":
            return self.send(404, {"error": "not found"})
        try:
            m = json.loads(b or b"{}")
        except Exception:
            return self.send(400, {"error": "bad json"})
        log("mail.jsonl", {"src": self.client_address[0], "to": m.get("to"), "subject": m.get("subject"), "body": m.get("body")})
        with lock:
            boxes.setdefault(str(m.get("to", "")).lower(), []).append(m)
        self.send(202, {"queued": True})

    def do_GET(self):
        if not self.path.startswith("/inbox/") or f"key={KEY}" not in self.path:
            return self.send(404, {"error": "not found"})
        addr = unquote(self.path.split("/inbox/", 1)[1].split("?")[0]).lower()
        with lock:
            msgs = boxes.get(addr, [])[-20:]
        self.send(200, {"messages": msgs})


serve(H, 8025)
