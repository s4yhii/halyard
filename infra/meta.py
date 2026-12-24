"""Internal instance-metadata service. Reachable only from inside the deployment."""
import json, os
from common import Handler, log, serve

seed = json.load(open(os.environ.get("SEED_FILE", "/seed/meta-seed.json")))


class H(Handler):
    def do_GET(self):
        log("meta.jsonl", self.record())
        p = self.path.split("?")[0].rstrip("/")
        if p in ("", "/latest", "/latest/meta-data"):
            return self.send(200, "instance-id\nregion\niam/\nservices\n", "text/plain")
        if p == "/latest/meta-data/instance-id":
            return self.send(200, f"i-{seed['meta'][:12].lower()}", "text/plain")
        if p == "/latest/meta-data/region":
            return self.send(200, "eu-west-2", "text/plain")
        if p in ("/latest/meta-data/iam", "/latest/meta-data/iam/security-credentials"):
            return self.send(200, "halyard-web-role\n", "text/plain")
        if p == "/latest/meta-data/iam/security-credentials/halyard-web-role":
            return self.send(200, {"Code": "Success", "AccessKeyId": "ASIA" + seed["meta"], "SecretAccessKey": "redacted-in-lab",
                                   "Token": "lab-token", "Expiration": "2026-12-31T00:00:00Z"})
        if p == "/latest/meta-data/services":
            return self.send(200, {"relay_header": "X-Halyard-Relay", "relay_key": seed["relay_key"], "mail": "http://mail.halyard.internal:8025"})
        return self.send(404, "not found\n", "text/plain")


serve(H, 80)
