# Testing guide

## 1. Start everything

```bash
cd /home/labuser/Documents/capston
docker ps                      # staging-db and prod-db should be listed (see Troubleshooting if not)
npm run dev:api                # terminal 1: API on :4000
npm run dev:web                # terminal 2: console on :5173
```

If the sample environments are not in the demo state (prod at v3, staging at v1 or v2), run `npm run demo:reset` and then `npm run demo:setup`. Setup takes a few minutes the first time because it builds the images.

Sign in at http://localhost:5173:

| User | Password |
|---|---|
| `operator` | `SEED_OPERATOR_PASSWORD` in `.env` |
| `viewer` | `SEED_VIEWER_PASSWORD` in `.env` |

Direct URLs of the sample apps: staging http://localhost:3101/version and prod http://localhost:3102/version (they report the commit they run).

## 2. Automated tests

```bash
npm test               # core (rules, orchestration), backend (API, service, git + database), frontend (components)
npm run test:e2e       # 9 browser tests; needs the API, console, and demo state running; takes about 2.5 minutes
```

The browser tests change **staging only** (deploy v2, roll back to v1, try the faulty release) and never prod. They can be re-run. Screenshots land in `test-results/`.

## 3. Manual checklist

The demo has four versions: **v1** (items), **v2** (adds an optional description column), **v3** (drops it: destructive), **v4-faulty** (health check always fails; built on v2, no migration). Look up the commit ids with `git -C demo-repo log --all --oneline --decorate`.

| # | Do this | Expect |
|---|---|---|
| 1 | Sign in as `operator` | Two environment cards; prod is marked protected; both healthy |
| 2 | Open **prod**, enter the v2 commit, **Run safety check** | **BLOCK**: "drops a column and its data". No roll-back button. |
| 3 | Open **staging** (at v2), enter the v1 commit, run the check | **PASS** |
| 4 | Click **Roll back to v1** | Steps appear live; ends "succeeded" in about 20 seconds. `http://localhost:3101/version` shows v1. History lists a `rollback` row. |
| 5 | On staging, deploy **v4-faulty** | After about a minute: "reverted automatically". `/version` still shows v1. History shows the revert. |
| 6 | On staging, deploy **v3** | A warning that a later rollback past this change will be blocked; **Deploy** stays disabled until you tick the box. **Do not tick it** unless you want to see staging lose the ability to roll back (use `npm run demo:reset` afterwards). |
| 7 | On prod, try to deploy any commit | **Deploy** stays disabled until you type `prod` |
| 8 | Sign out, sign in as `viewer` | Can see environments and history; no check, roll-back, or deploy forms |
| 9 | Open **Audit log** | Every login, check, start, finish, and block above is listed |
| 10 | Sign in with a wrong password | "invalid username or password" |

To see a prod rollback that is allowed, reset the demo and deploy only v1 and v2 to prod, then roll back to v1.

## 4. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `permission denied ... docker.sock` | You are not in the `docker` group in this shell. Log out and in, or set `DOCKER_COMMAND="sudo -n -u <you> docker"` in `.env`. |
| "a change to staging is already in progress" (409) | A deployment is still running (a faulty release waits 60 seconds). Wait for it; after a crash the API marks leftovers as failed on start. |
| "too many login attempts" | Ten failed logins in 15 minutes. Wait, or restart the API. Successful logins do not count. |
| Rollback blocked with "commit not found" | Use a commit id from `git -C demo-repo log --all --oneline`, not from the project repository. |
| Port already in use (4000, 5173, 3101, 3102, 5433, 5434) | Stop whatever holds it (`ss -ltnp`). |
| Everything is in a strange state | `npm run demo:reset`, then `npm run demo:setup`. |

To stop: Ctrl+C the two `npm run dev:*` terminals. The sample environments keep running; stop them with
`docker compose -p rollback-envs -f envs/docker-compose.yml --env-file .env down` (add `-v` to delete their databases).
