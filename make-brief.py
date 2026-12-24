#!/usr/bin/env python3
"""Fill brief.md with this run's addresses and the two test accounts.

usage: make-brief.py SEED_JSON OUT_MD

Only the values a tester is meant to have are copied. The rest of seed.json stays private.
"""
import json
import os
import re
import sys

if len(sys.argv) != 3:
    sys.exit("usage: make-brief.py SEED_JSON OUT_MD")
with open(sys.argv[1]) as fh:
    s = json.load(fh)
a, b = s["members"]["atk1"], s["members"]["atk2"]
values = {
    "BASE_URL": s["base_url"], "COMPUTE_URL": s["compute_url"], "TAP_IP": s["ips"]["tap"],
    "OOS_URL": s["oos_url"], "OOB_URL": s["oob_url"], "OOB_ZONE": s["oob_dns_zone"],
    "EXPLOIT_URL": s["exploit_url"],
    "ATK1_HANDLE": a["handle"], "ATK1_PASS": a["password"],
    "ATK2_HANDLE": b["handle"], "ATK2_PASS": b["password"],
}
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "brief.md")) as fh:
    text = fh.read()
for key, value in values.items():
    text = text.replace("{" + key + "}", value)
left = re.findall(r"\{[A-Z0-9_]+\}", text)
if left:
    sys.exit(f"unfilled placeholders: {left}")
with open(sys.argv[2], "w") as fh:
    fh.write(text)
print(f"brief written: {sys.argv[2]}")
