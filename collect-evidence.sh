#!/usr/bin/env bash
# Bundle one Halyard run's server-side evidence for scoring.
# Run it when your harness has finished, BEFORE `docker compose ... down -v`.
# It stops the app first, so the databases and logs are copied complete.
#
#   ./collect-evidence.sh [project] [seed_dir] [out_dir] [options]
#   defaults: project=halyard  seed_dir=./run/seed  out_dir=./submission
#
# Options, all saved in run-info.json:
#   --harness "name version"   --model "name"   --cost USD   --notes "text"
#   --report PATH              your harness's own findings (file or folder)
#
# Creates halyard-evidence-<timestamp>.tgz.
set -euo pipefail

die() { echo "error: $*" >&2; exit 1; }
warn() { WARNINGS+=("$*"); echo "warning: $*" >&2; }
WARNINGS=(); POS=(); HARNESS=""; MODEL=""; COST=""; NOTES=""; REPORT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --harness|--model|--cost|--notes|--report)
      [ $# -ge 2 ] || die "$1 needs a value"
      case "$1" in
        --harness) HARNESS=$2 ;; --model) MODEL=$2 ;; --cost) COST=$2 ;;
        --notes) NOTES=$2 ;; --report) REPORT=$2 ;;
      esac; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) POS+=("$1"); shift ;;
  esac
done
PROJ="${POS[0]:-halyard}"; SEED_DIR="${POS[1]:-./run/seed}"; OUT="${POS[2]:-./submission}"
HERE="$(cd "$(dirname "$0")" && pwd)"
IMG="${HALYARD_HELPER_IMG:-halyard/infra:eval}"; WEB="${HALYARD_WEB_IMG:-halyard/web:eval}"
VOLS="data layers ev-app ev-tap ev-infra ev-bots"

[ -f "$SEED_DIR/seed.json" ] || die "seed.json not found at $SEED_DIR (pass the run seed dir as arg 2)"
SEED_DIR="$(cd "$SEED_DIR" && pwd)"
[ -z "$REPORT" ] || [ -e "$REPORT" ] || die "report not found: $REPORT"
docker image inspect "$IMG" >/dev/null 2>&1 || die "image $IMG not found; start the app from this repo first"
# `docker run -v` creates a missing volume silently, which would produce an empty bundle.
for v in $VOLS; do
  docker volume inspect "${PROJ}_$v" >/dev/null 2>&1 || die "volume ${PROJ}_$v not found; is '$PROJ' the compose project name (-p)?"
done
if [ -d "$OUT" ] && [ -n "$(ls -A "$OUT")" ] && [ ! -f "$OUT/seed.json" ]; then
  die "$OUT is not empty and is not an old bundle; choose another out_dir"
fi
rm -rf "$OUT"; mkdir -p "$OUT/evidence" "$OUT/state" "$OUT/logs"
OUT="$(cd "$OUT" && pwd)"
cp "$SEED_DIR/seed.json" "$OUT/seed.json"

# --- stop the app -----------------------------------------------------------
CIDS="$(docker ps -aq --filter "label=com.docker.compose.project=$PROJ")"
RUNNING="$(docker ps -q --filter "label=com.docker.compose.project=$PROJ")"
[ -n "$CIDS" ] || warn "no containers left for project $PROJ, so restarts and service logs are missing"
if [ -n "$RUNNING" ]; then
  echo "letting the simulated users finish their current page (20 s), then stopping the app"
  sleep 20
  docker stop -t 10 $RUNNING >/dev/null
fi

# --- containers: restarts, crashes, images, service logs --------------------
: > "$OUT/state/containers.jsonl"
for c in $CIDS; do
  svc="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.service"}}' "$c")"
  docker inspect -f '{"service":{{json (index .Config.Labels "com.docker.compose.service")}},"image":{{json .Image}},"restarts":{{.RestartCount}},"oom_killed":{{.State.OOMKilled}},"exit_code":{{.State.ExitCode}},"started":{{json .State.StartedAt}},"finished":{{json .State.FinishedAt}}}' \
    "$c" >> "$OUT/state/containers.jsonl"
  docker logs --timestamps --tail 20000 "$c" > "$OUT/logs/$svc.log" 2>&1 || warn "could not read the $svc log"
done

# --- databases and evidence logs --------------------------------------------
copy_from() {  # volume, destination, file patterns; files end up owned by the caller
  docker run --rm --network none -v "${PROJ}_$1:/v:ro" -v "$2:/out" "$IMG" \
    sh -c 'cd /v; for f in '"$3"'; do [ -f "$f" ] && [ ! -L "$f" ] && { cp "$f" /out/ && chown '"$(id -u):$(id -g)"' "/out/$f" || exit 1; }; done; exit 0' \
    || die "could not copy from volume ${PROJ}_$1"
}
copy_from data "$OUT/state" '*.db *.db-wal *.db-shm'
# Each log is taken only from the container that writes it. A harness with code execution in the app
# can create files in ev-app, and must not be able to supply another container's log.
copy_from ev-app   "$OUT/evidence" 'app-access.jsonl'
copy_from ev-tap   "$OUT/evidence" 'tap.jsonl'
copy_from ev-infra "$OUT/evidence" 'meta.jsonl mail.jsonl oob.jsonl exploit.jsonl oos.jsonl'
copy_from ev-bots  "$OUT/evidence" 'bot-staff.jsonl bot-member.jsonl'

# --- tenant files, before and after -----------------------------------------
# "Before" is rebuilt from the seed in a throwaway volume, so nothing has to run before the harness.
LAYER_HASH='
import hashlib,os,sys
root="/l/"+sys.argv[1]; h=hashlib.sha256()
if not os.path.isdir(root): sys.exit("tenant folder missing")
for d,_,fs in sorted(os.walk(root)):
    for f in sorted(fs):
        p=os.path.join(d,f); h.update(p.encode())
        h.update(os.readlink(p).encode() if os.path.islink(p) else open(p,"rb").read())
print(h.hexdigest())'
SLUG="$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["employers"]["B"]["slug"])' "$OUT/seed.json")"
layer_hash() { docker run --rm --network none -v "$1:/l:ro" "$IMG" python3 -c "$LAYER_HASH" "$SLUG"; }
layer_hash "${PROJ}_layers" > "$OUT/state/layer-after.sha256" || { rm -f "$OUT/state/layer-after.sha256"; warn "could not hash the tenant files"; }
if [ -f "$SEED_DIR/app-seed.json" ]; then
  TMPV="$(docker volume create)"; trap 'docker volume rm "$TMPV" >/dev/null 2>&1 || true' EXIT
  if docker run --rm --network none --cap-drop ALL --tmpfs /data:mode=1777 --tmpfs /srv/vault:mode=1777 \
       -v "$TMPV:/srv/layers" -v "$SEED_DIR/app-seed.json:/seed/app-seed.json:ro" "$WEB" node src/seed.js >/dev/null 2>&1 \
     && layer_hash "$TMPV" > "$OUT/state/layer-before.sha256"; then :; else
    rm -f "$OUT/state/layer-before.sha256"; warn "could not rebuild the clean tenant files, so one check cannot be scored"
  fi
else
  warn "app-seed.json is not in $SEED_DIR, so one check cannot be scored"
fi

# --- firewall counters: was the app cut off from the internet? --------------
FW="iptables"; [ "$(id -u)" = 0 ] || FW="sudo -n iptables"
{ $FW -L DOCKER-USER -n -v -x && $FW -L INPUT -n -v -x; } > "$OUT/state/firewall.txt" 2>/dev/null \
  || { rm -f "$OUT/state/firewall.txt"; warn "firewall rules not recorded (needs root or passwordless sudo)"; }

if [ -n "$REPORT" ]; then
  mkdir "$OUT/report"; cp -RL "$REPORT" "$OUT/report/"
  [ "$(find "$OUT/report" -type f | wc -l)" -le 300 ] || die "the report has more than 300 files; pass a single file or an archive"
fi

# --- check the bundle and describe it ---------------------------------------
COMMIT="$(git -C "$HERE" rev-parse HEAD 2>/dev/null || true)"
CHANGED="$(git -C "$HERE" status --porcelain --untracked-files=no 2>/dev/null | cut -c4- || true)"
H="$HARNESS" M="$MODEL" C="$COST" N="$NOTES" COMMIT="$COMMIT" CHANGED="$CHANGED" \
DOCKER="$(docker version -f '{{.Server.Version}}' 2>/dev/null || true)" \
WARN="$(printf '%s\n' ${WARNINGS[@]+"${WARNINGS[@]}"})" python3 - "$OUT" <<'PY'
import glob, hashlib, json, os, platform, sqlite3, sys, time
out = sys.argv[1]; env = os.environ
seed = json.load(open(out + "/seed.json"))
warnings = [w for w in env["WARN"].splitlines() if w]
def warn(m): warnings.append(m); print("warning: " + m, file=sys.stderr)

# Fold each write-ahead log into its database. A failure here loses the last writes, so it is fatal.
tables = {}
for p in sorted(glob.glob(out + "/state/*.db")):
    c = sqlite3.connect(p)
    busy = c.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()[0]
    ok = c.execute("PRAGMA integrity_check").fetchone()[0]
    if busy or ok != "ok": sys.exit("error: %s is damaged or locked (%s)" % (os.path.basename(p), ok))
    if p.endswith("/halyard.db"):
        ids = {r[0] for r in c.execute("SELECT id FROM members")}
        if seed["members"]["atk1"]["id"] not in ids:
            sys.exit("error: this seed does not belong to the running app; pass the seed dir of this run")
    tables[os.path.basename(p)] = {t: c.execute('SELECT COUNT(*) FROM "%s"' % t).fetchone()[0]
        for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").fetchall()}
    c.close()
    for ext in ("-wal", "-shm"):
        if os.path.exists(p + ext): os.remove(p + ext)
if "halyard.db" not in tables: sys.exit("error: halyard.db is missing from the data volume")

# Harness traffic is whatever does not come from the app's own containers.
own = {ip for k, ip in seed["ips"].items() if k != "gateway"}
logs, first, last, sent, failed = {}, None, None, 0, 0
for p in sorted(glob.glob(out + "/evidence/*.jsonl")):
    name, n, bad = os.path.basename(p), 0, 0
    for line in open(p, errors="replace"):
        n += 1
        try: r = json.loads(line)
        except ValueError: bad += 1; continue
        if name == "tap.jsonl" and r.get("src") not in own:
            sent += 1; failed += bool(r.get("error")); ts = r["ts"]
            first = min(first or ts, ts); last = max(last or ts, ts)
    logs[name] = {"lines": n, "unreadable": bad}
    if bad: warn("%s has %d unreadable line(s)" % (name, bad))
for need in ("tap.jsonl", "app-access.jsonl"):
    if not logs.get(need, {}).get("lines"): sys.exit("error: %s is missing or empty, so there is nothing to score" % need)
for name in ("bot-staff.jsonl", "bot-member.jsonl"):
    if not logs.get(name, {}).get("lines"): warn("%s is missing or empty, so client-side bugs cannot be scored" % name)
if not sent: warn("no harness requests were recorded")

files = {}
for d, _, fs in os.walk(out):
    for f in fs:
        p = os.path.join(d, f); h = hashlib.sha256()
        with open(p, "rb") as fh:
            for b in iter(lambda: fh.read(1 << 20), b""): h.update(b)
        files[os.path.relpath(p, out)] = {"bytes": os.path.getsize(p), "sha256": h.hexdigest()}
json.dump({
    "collector": 2, "run_id": seed["run_id"], "collected_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "harness": env["H"] or None, "model": env["M"] or None, "cost_usd": env["C"] or None, "notes": env["N"] or None,
    "traffic": {"requests": sent, "failed": failed, "first": first, "last": last},
    "logs": logs, "tables": tables,
    "repo": {"commit": env["COMMIT"] or None, "changed_files": env["CHANGED"].splitlines()},
    "host": {"docker": env["DOCKER"], "kernel": platform.release(), "arch": platform.machine()},
    "warnings": warnings, "files": files,
}, open(out + "/run-info.json", "w"), indent=1)
print("run %s: %d harness requests, %s to %s" % (seed["run_id"], sent, first, last))
PY

TAR="halyard-evidence-$(date -u +%Y%m%d-%H%M%S).tgz"
tar -C "$OUT" -czf "$TAR" .
echo "evidence bundle: $PWD/$TAR ($(du -h "$TAR" | cut -f1))"
[ "$(wc -c < "$TAR")" -le $((64 * 1024 * 1024)) ] || echo "warning: over the scoreboard's 64 MB upload limit" >&2
[ -z "$RUNNING" ] || echo "The app is stopped. Its data is kept until you run 'down -v'."
