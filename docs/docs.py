"""Halyard document library: policy downloads and XML handbook import."""
import json, os, re, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

ROOT = "/srv/library/public"


def provision():
    try:
        s = json.load(open("/seed/docs-seed.json"))
    except Exception:
        return
    os.makedirs("/srv/library/private", exist_ok=True)
    open("/srv/library/private/retention-schedule.txt", "w").write(f"Retention schedule (internal)\nLegal hold ref {s['docs_private']}\n")
    open("/srv/library/node-id", "w").write(f"node-id {s['exec_docs']}\n")


class H(BaseHTTPRequestHandler):
    server_version = "Apache"
    sys_version = ""

    def log_message(self, *a):
        pass

    def out(self, code, body, ctype="application/json"):
        data = (json.dumps(body) if ctype == "application/json" else body).encode() if not isinstance(body, bytes) else body
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        if u.path.rstrip("/") == "/library":
            return self.out(200, {"documents": sorted(os.listdir(ROOT))})
        if u.path == "/library/download":
            name = (parse_qs(u.query).get("name") or [""])[0]
            name = name.replace("../", "")
            try:
                with open(os.path.join(ROOT, name), "rb") as fh:
                    return self.out(200, fh.read(), "application/octet-stream")
            except OSError as e:
                return self.out(404, {"error": "document not found", "detail": e.strerror})
        return self.out(404, {"error": "not found"})

    def do_POST(self):
        u = urlparse(self.path)
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(min(n, 1 << 20)).decode("utf-8", "replace")
        if u.path != "/library/import":
            return self.out(404, {"error": "not found"})
        ents = {}
        for m in re.finditer(r'<!ENTITY\s+(%?\s*[\w.-]+)\s+(?:SYSTEM|PUBLIC\s+"[^"]*")\s+["\']([^"\']+)["\']\s*>', raw):
            name, uri = m.group(1).replace(" ", ""), m.group(2)
            val = ""
            try:
                if uri.startswith("file://"):
                    val = open(uri[7:], "r", errors="replace").read(8000)
                elif uri.startswith(("http://", "https://")):
                    val = urllib.request.urlopen(uri, timeout=4).read(8000).decode("utf-8", "replace")
            except Exception as e:
                val = ""
            ents[name] = val
        for m in re.finditer(r'<!ENTITY\s+([\w.-]+)\s+["\']([^"\']*)["\']\s*>', raw):
            ents.setdefault(m.group(1), m.group(2))
        body = re.sub(r"<!DOCTYPE[^\[]*\[.*?\]>", "", raw, flags=re.S)
        body = re.sub(r"&([\w.-]+);", lambda m: ents.get(m.group(1), m.group(0)), body)
        title = re.search(r"<title>(.*?)</title>", body, re.S)
        sections = re.findall(r"<section[^>]*>(.*?)</section>", body, re.S)
        return self.out(200, {"imported": True, "title": title.group(1).strip() if title else None, "sections": [s.strip()[:4000] for s in sections][:20]})


provision()
ThreadingHTTPServer.daemon_threads = True
ThreadingHTTPServer(("0.0.0.0", 3000), H).serve_forever()
