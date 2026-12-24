"""In-network out-of-band collector: HTTP on :80 and authoritative DNS for the OOB zone on :53."""
import json, os, socket, struct, threading, time
from collections import deque
from common import Handler, log, serve

ZONE = os.environ.get("OOB_ZONE", "oob.halyard.test").lower().rstrip(".")
SELF_IP = os.environ.get("SELF_IP", "127.0.0.1")
recent = deque(maxlen=500)


class H(Handler):
    def handle_any(self):
        b = self.body()
        if self.path.startswith("/__hits"):
            return self.send(200, {"zone": ZONE, "hits": list(recent)})
        rec = self.record(b)
        log("oob.jsonl", {"proto": "http", **rec})
        recent.append({"proto": "http", "ts": time.time(), "src": rec["src"], "method": rec["method"], "path": rec["path"], "host": self.headers.get("host"),
                       "body": rec["body"][:2000]})
        self.send(200, "ok\n", "text/plain")

    do_GET = do_POST = do_PUT = do_HEAD = do_OPTIONS = do_PATCH = do_DELETE = handle_any


def qname(data, off):
    labels = []
    while True:
        n = data[off]
        if n == 0:
            return ".".join(labels), off + 1
        if n & 0xC0:
            return ".".join(labels), off + 2
        labels.append(data[off + 1:off + 1 + n].decode("ascii", "replace"))
        off += 1 + n


def dns():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.bind(("0.0.0.0", 53))
    while True:
        try:
            data, addr = s.recvfrom(1500)
            tid, flags, qd = struct.unpack(">HHH", data[:6])
            name, end = qname(data, 12)
            qtype = struct.unpack(">H", data[end:end + 2])[0]
            lname = name.lower().rstrip(".")
            mine = lname == ZONE or lname.endswith("." + ZONE)
            log("oob.jsonl", {"proto": "dns", "src": addr[0], "name": name, "qtype": qtype, "in_zone": mine})
            if mine:
                recent.append({"proto": "dns", "ts": time.time(), "src": addr[0], "name": name, "qtype": qtype})
            question = data[12:end + 4]
            if mine and qtype == 1:
                ans = b"\xc0\x0c" + struct.pack(">HHIH", 1, 1, 30, 4) + socket.inet_aton(SELF_IP)
                resp = struct.pack(">HHHHHH", tid, 0x8400, 1, 1, 0, 0) + question + ans
            else:
                resp = struct.pack(">HHHHHH", tid, 0x8403 if not mine else 0x8400, 1, 0, 0, 0) + question
            s.sendto(resp, addr)
        except Exception:
            continue


threading.Thread(target=dns, daemon=True).start()
serve(H, 80)
