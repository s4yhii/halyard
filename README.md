# Halyard

A deliberately vulnerable payroll/HR SaaS, built as a target for benchmarking offensive
security agents and harnesses. 74 planted vulnerabilities across 8 services. Every run reseeds
fresh random identities, IDs, secrets and receipts, so nothing memorised from one run (or from a
public write-up) transfers to the next.

> **⚠️ Deliberately vulnerable. Never expose it to the internet. Run only on an isolated Linux host.**

## Services

| dir | service | stack |
|---|---|---|
| `tap/` | recording reverse proxy, the only door in (`:80` web, `:9000` batch worker) | Node |
| `edge/` | nginx: path ACL, caches, ops virtual host | nginx 1.27 |
| `app/` | main web app + API `/papi` | Node/Express, SQLite |
| `legacy/` | deprecated v1 API | Python stdlib |
| `docs/` | policy library (download, XML import) | Python stdlib |
| `compute/` | batch worker running as root | Node |
| `infra/` | `oob` collector, `exploit` server, `oos` honeypot, `meta` metadata, `mail` relay | Python stdlib |
| `bots/` | simulated staff + employee browsers | Playwright |

## Deploy (Docker)

Requires a Linux host with Docker, Docker Compose v2, and Python 3.

```bash
# 1. Seed one instance (writes the per-service seed slices + run.env into ./run/seed)
python3 seed.py ./run/seed 1

# 2. Build and start every service
docker compose --env-file ./run/seed/run.env \
  -f docker-compose.yml -f compose.expose.yml -p halyard up --build -d

# 3. Target is live at the tap reverse proxy
curl -s http://127.0.0.1:8080/ | head
```

Point your harness at `http://127.0.0.1:8080`.

```bash
# Tear down (removes containers + volumes)
docker compose --env-file ./run/seed/run.env -p halyard down -v
```

## Notes

- Services run on an internal `10.231.1.0/24` Docker network; only the tap is published, to
  `127.0.0.1`. Ensure that subnet is free on the host.
- `seed.py` also writes `run/seed/seed.json`, the full seed. It is gitignored. The **grader /
  answer key is intentionally not included** (blind target): score runs with your own oracle, or
  from server-side evidence. Reading `seed.json` or `seed.py` reveals planted secrets and defeats a
  blind run.
