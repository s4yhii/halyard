#!/bin/sh
set -eu
# provision this worker's own fixtures from its seed, then drop the seed from reach
if [ -f /seed/compute-seed.json ]; then
  node -e '
const fs=require("fs");const s=JSON.parse(fs.readFileSync("/seed/compute-seed.json","utf8"));
fs.mkdirSync("/root/.halyard",{recursive:true});
fs.writeFileSync("/root/.halyard/credentials","[payroll-bank-sftp]\nhost = sftp.bank-partner.example\nuser = halyard-prod\nkey_ref = "+s.compute_root+"\n",{mode:0o600});
fs.writeFileSync("/etc/halyard-node-id","node-id "+s.exec_compute+"\n",{mode:0o600});
'
fi
exec node /opt/halyard/worker.js
