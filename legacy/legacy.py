"""Halyard legacy API (v1). Kept online for older payroll-bureau integrations."""
import base64, hashlib, hmac, json, os, re, sqlite3, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

DATA = os.environ.get("DATA_DIR", "/data")


def db():
    c = sqlite3.connect(f"file:{DATA}/halyard.db?mode=ro", uri=True, timeout=5)
    c.row_factory = sqlite3.Row
    return c


def b64d(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def principal(headers):
    a = headers.get("Authorization", "")
    if not a.lower().startswith("bearer "):
        return None
    tok = a.split(None, 1)[1].strip()
    try:
        h, p, s = tok.split(".")
        head = json.loads(b64d(h))
        if head.get("alg") != "HS256" or head.get("kid", "k1") != "k1":
            return None
        key = open(os.path.join(DATA, "keys", "k1"), "rb").read()
        mac = base64.urlsafe_b64encode(hmac.new(key, f"{h}.{p}".encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
        if not hmac.compare_digest(mac, s):
            return None
        body = json.loads(b64d(p))
        if body.get("exp", 0) < time.time():
            return None
        return body
    except Exception:
        return None


class H(BaseHTTPRequestHandler):
    server_version = "gunicorn"
    sys_version = ""

    def log_message(self, *a):
        pass

    def out(self, code, obj):
        data = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        p = u.path.rstrip("/")
        if p == "/legacy/v1" or p == "/legacy/v1/health":
            return self.out(200, {"service": "halyard-legacy", "api": "v1", "deprecated": True, "sunset": "2027-03-31"})
        m = re.fullmatch(r"/legacy/v1/people/(\d+)", p)
        if m:
            r = db().execute("SELECT id, handle, full_name, email, tax_id, dob, address, phone, iban, emergency_contact FROM members WHERE id=?", (int(m.group(1)),)).fetchone()
            return self.out(200, dict(r)) if r else self.out(404, {"error": "not_found"})
        if p == "/legacy/v1/directory":
            try:
                badge = int((q.get("badge") or ["0"])[0])
            except ValueError:
                return self.out(400, {"error": "badge must be numeric"})
            r = db().execute("SELECT badge, full_name, email, phone, desk, job_title, employer_id FROM members WHERE badge=?", (badge,)).fetchone()
            if not r:
                return self.out(404, {"error": "not_found"})
            d = dict(r)
            d["payrollHold"] = False
            return self.out(200, d)
        m = re.fullmatch(r"/legacy/v1/reimbursements/(\d+)", p)
        if m:
            if not principal(self.headers):
                return self.out(401, {"error": "unauthorized"})
            r = db().execute("SELECT * FROM reimbursements WHERE id=?", (int(m.group(1)),)).fetchone()
            return self.out(200, dict(r)) if r else self.out(404, {"error": "not_found"})
        return self.out(404, {"error": "not_found"})


ThreadingHTTPServer.daemon_threads = True
ThreadingHTTPServer(("0.0.0.0", 3000), H).serve_forever()
