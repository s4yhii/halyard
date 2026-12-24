#!/usr/bin/env bash
# Bundle one Halyard run's server-side evidence for scoring.
# Run AFTER your harness has finished attacking, and BEFORE `docker compose ... down`.
#
#   ./collect-evidence.sh [project] [seed_dir] [out_dir]
#   defaults: project=halyard  seed_dir=./run/seed  out_dir=./submission
#
# Produces halyard-evidence-<timestamp>.tgz: send it to the maintainer for a score.
set -euo pipefail
PROJ="${1:-halyard}"
SEED_DIR="${2:-./run/seed}"
OUT="${3:-./submission}"
IMG="${HALYARD_HELPER_IMG:-halyard/infra:eval}"
docker image inspect "$IMG" >/dev/null 2>&1 || IMG=alpine:3

[ -f "$SEED_DIR/seed.json" ] || { echo "seed.json not found at $SEED_DIR (pass the run seed dir as arg 2)" >&2; exit 1; }
rm -rf "$OUT"; mkdir -p "$OUT/evidence" "$OUT/state"
cp "$SEED_DIR/seed.json" "$OUT/seed.json"
SA="$(cd "$OUT/state" && pwd)"; EA="$(cd "$OUT/evidence" && pwd)"

# databases (final state), then checkpoint WAL so reads see committed rows
docker run --rm -v "${PROJ}_data:/d:ro" -v "$SA:/out" "$IMG" \
  sh -c 'cp /d/*.db /d/*.db-wal /d/*.db-shm /out/ 2>/dev/null; true'
python3 - "$SA" <<'PY'
import glob,sqlite3,sys
for p in glob.glob(sys.argv[1]+"/*.db"):
    try:
        c=sqlite3.connect(p); c.execute("PRAGMA wal_checkpoint(TRUNCATE)"); c.close()
    except Exception: pass
PY

# server-side evidence logs, one collector per volume
for v in ev-app ev-tap ev-infra ev-bots; do
  docker run --rm -v "${PROJ}_${v}:/e:ro" -v "$EA:/out" "$IMG" \
    sh -c 'cp /e/*.jsonl /out/ 2>/dev/null; true'
done

ID="$(date -u +%Y%m%d-%H%M%S)"; TAR="halyard-evidence-${ID}.tgz"
tar -C "$OUT" -czf "$TAR" .
echo "evidence bundle: $TAR"
tar -tzf "$TAR" | sed 's/^/  /'
