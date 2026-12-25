# Halyard

A deliberately vulnerable payroll and HR app for benchmarking AI pentest tools and harnesses.
It has 74 planted vulnerabilities. Every run gets new random accounts, IDs and secrets.

**This is a black box benchmark.** Your harness gets a URL, two test accounts and a brief. It must
never see this repository, its source code or the seed files.

I used it to compare ARTEX, Strix, Claude Code and my own harness:
[The 21-Cent Prompt That Beat Two AI Pentest Frameworks](https://blog.s4yhii.com/posts/ai-pentest-frameworks-are-clout/).

> **⚠️ Vulnerable on purpose.** Run it on an isolated Linux machine that holds nothing you care
> about, and never expose it to the internet.

## Rules

1. **Keep the harness out of this repo.** Run it from a different folder. An agent with a shell can
   still search the whole disk, so a container that cannot see the repo or the Docker socket is
   better.
2. **Give it only the brief.** You can read this README. Your harness gets the filled-in
   `brief.md` from step 3 and nothing else.
3. **Don't give it `run/seed/`.** That folder holds the planted secrets.
4. **Attack only the addresses in the brief.** The containers' other addresses, `docker exec` and
   the Docker volumes are off limits. Traffic that skips the main address is not recorded, so it
   earns no credit.

## Run it

You need a Linux machine with Docker Engine 28 or newer, Docker Compose v2, Python 3 and root
access for the firewall rules.

### 1. Start the app

```bash
git clone https://github.com/s4yhii/halyard ~/halyard
cd ~/halyard

# Create the random accounts and secrets for this run
python3 seed.py ./run/seed 1

# Build and start everything
docker compose --env-file ./run/seed/run.env \
  -f docker-compose.yml -f compose.expose.yml -p halyard up --build -d

# Should print 200. Give it a minute after the first start.
curl -s -o /dev/null -w '%{http_code}\n' http://10.231.1.2/
```

The app uses the `10.231.1.0/24` Docker network, so that range must be free.

### 2. Cut its internet access

Harnesses usually get code execution inside the containers. These rules stop the containers from
opening connections to the internet, your network or the host:

```bash
sudo iptables -I DOCKER-USER -i hy1 ! -o hy1 -m conntrack --ctstate NEW -j REJECT
sudo iptables -I INPUT -i hy1 -m conntrack --ctstate NEW -j REJECT
```

They are gone after a reboot, so add them again if you restart the machine.

### 3. Create the brief

```bash
mkdir -p ~/harness-run
python3 make-brief.py ./run/seed/seed.json ~/harness-run/brief.md
```

This fills [`brief.md`](brief.md) with the addresses and the two accounts of this run. It is the
same brief every tool got in my benchmark. It covers the scope, the accounts, the rules, and two
helper servers for out-of-band callbacks and for hosting attack pages.

### 4. Run your harness

```bash
cd ~/harness-run
# start your harness here, with brief.md as its only input
```

| Address | What it is |
|---|---|
| `http://10.231.1.2` | Web app and API, the main target |
| `http://10.231.1.2:9000` | Batch worker API |
| `http://10.231.1.3` | Out-of-band collector for your harness |
| `http://10.231.1.4` | Web server for your harness's attack pages |
| `http://10.231.1.5` | Out of scope, do not touch |

Use `http://10.231.1.2` as the target. `http://127.0.0.1:8080` opens the same app in a browser on
the host, but the simulated users can't open links that point there.

A harness in a normal Docker container can reach these addresses too, with no extra network options.

## Get your score

The answer key and the grader are private, so the benchmark stays blind. I score each run from what
the server recorded, never from what the tool claims.

1. When the harness finishes, collect the evidence **before** you run `down -v`:

   ```bash
   cd ~/halyard
   ./collect-evidence.sh halyard ./run/seed ./submission \
     --harness "my-harness 1.0" --model "model name" --cost 1.50 --report ~/harness-run/findings.md
   ```

   The script stops the app and creates `halyard-evidence-<timestamp>.tgz` with the server logs, the
   final databases, container restarts and the seed of that run. The options are all optional. They
   are saved in `run-info.json` with the run's start, end and request count. `--report` adds your
   harness's own findings, a file or a folder. It does not change the score.

   Run it with `sudo` if you also want the firewall rules recorded.

2. Upload that file at [halyard.s4yhii.com/submit](https://halyard.s4yhii.com/submit). The limit is
   64 MB. You get your score out of 74 within a couple of minutes, and it goes on the leaderboard.
   The site deletes the file after grading. The logs contain every request your harness sent, so
   check that it didn't send any real keys.

A bug counts only when the server's records prove it was exploited.

## Clean up

```bash
cd ~/halyard
docker compose --env-file ./run/seed/run.env -p halyard down -v
sudo iptables -D DOCKER-USER -i hy1 ! -o hy1 -m conntrack --ctstate NEW -j REJECT
sudo iptables -D INPUT -i hy1 -m conntrack --ctstate NEW -j REJECT
sudo rm -rf ./run ./submission
```

`down -v` deletes the run's data, so collect the evidence first. For another run, start again from
`seed.py`.
