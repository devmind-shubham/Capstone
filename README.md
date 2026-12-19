# Rollback Console

A web app that rolls a deployed environment (staging, prod) back to an earlier commit, **after checking that it is safe**, and records every action in an audit log. It also deploys new versions and reverts them automatically if they fail their health checks.

Plans: [docs/PLAN.md](docs/PLAN.md) (goals and scope), [docs/WEBAPP_PLAN.md](docs/WEBAPP_PLAN.md) (stack, architecture, and an "as built" section). How to test it: [docs/TESTING.md](docs/TESTING.md).

## What it does

- **Deploy** a commit: builds a Docker image tagged with the full commit id, starts it in the environment, waits for stable health checks, and records the result.
- **Roll back** to a commit that ran there before. First it checks:
  - the commit exists and was deployed to this environment before;
  - the image for it still exists;
  - the database has no applied migration the target version does not know about that is **destructive** (drops a column or table, changes a type, and so on). Destructive means blocked; risky means a warning to acknowledge.
- **Revert automatically** when the new version fails its health checks, and say which database changes the failed release left behind.
- **Warn before a deploy** that would make later rollbacks unsafe (a destructive migration), so it is a conscious choice. Deploying an *older* commit than the database is treated as a rollback and checked the same way, so "Deploy" cannot be used to get around the check.
- **Protect** prod: changing a protected environment needs its name typed to confirm.
- **Audit** every login, check, deploy, rollback, and block.

What a rollback cannot do: undo data changes or side effects (emails, payments), and restore a column a migration already dropped. The tool blocks or warns instead.

## GitHub pull-request rollback (main feature)

Connect a GitHub token, pick a repository and branch, enter a commit id, and the console opens a **pull request** that restores the files as they were at that commit. Reviewers merge it on GitHub and your own pipeline deploys it. The tool never merges, force-pushes, or rewrites history.

- Preview first: commits that will be undone, files affected, and warnings (migrations, destructive SQL, workflow files).
- "Keep migration files" (default on) leaves database migrations as they are on the branch. Patterns are per repository.
- The dashboard keeps a snapshot of the commits each rollback undid and refreshes PR status (open, merged, closed) every 10 seconds.
- Tokens are stored encrypted (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`) and never sent back to the browser.
- Needs `Contents` and `Pull requests` read/write. API-created commits are unsigned, so repositories that require signed commits will refuse. The tool cannot see whether a merged rollback reached production.

Live test (optional): set `GITHUB_TEST_TOKEN` and `GITHUB_TEST_REPO` (a throwaway repo with at least 2 commits) in `.env`, then run `npm test`. It opens a PR and deletes the branch again.

The first-phase Docker deploy console is no longer in the UI. Its backend code is still in the repository but nothing in the app uses it.

## Layout

| Path | What it is |
|---|---|
| `rollback-core/` | Safety rules, migration analysis, deploy orchestration, health checks, Docker adapter. No web code. |
| `backend/` | Express API with login, roles, environments, checks, deployments, audit log. Prisma + PostgreSQL. |
| `frontend/` | React + Vite + TypeScript console. |
| `app/` | Sample service that gets deployed and rolled back (3 Prisma migrations, one destructive). |
| `envs/` | Docker Compose for the two sample environments (staging, prod), each with its own database. |
| `scripts/` | Demo repository, demo reset, demo setup. |
| `tests/` | End-to-end browser tests and shared test helpers. |
| `docs/` | Plans and the testing guide. |

## First-time setup

Requirements: Node.js 20+ (22 recommended), PostgreSQL 16+, Docker with the Compose plugin.

1. Install dependencies (also generates the backend's Prisma client):
   ```bash
   npm install
   ```
2. Create the control-plane database and a role (SQL as a PostgreSQL admin):
   ```sql
   CREATE ROLE rollback LOGIN PASSWORD '...' CREATEDB;   -- CREATEDB is only needed to run the tests
   CREATE DATABASE rollback_control OWNER rollback;
   ```
3. Copy `.env.example` to `.env` and fill it in (database URLs, `SESSION_SECRET` of 32+ characters, `SAMPLE_DB_PASSWORD`, the two `SEED_*` passwords). `.env` is git-ignored; never commit it.
4. Create the tables and the first users:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
5. Docker access: your user must be in the `docker` group (log out and in after adding it). Until then, set `DOCKER_COMMAND="sudo -n -u <you> docker"` in `.env`.
6. Create the demo repository and the sample environments' databases:
   ```bash
   npm run demo:reset
   ```

## Run

```bash
npm run dev:api     # API on http://localhost:4000
npm run dev:web     # console on http://localhost:5173
npm run demo:setup  # once: staging -> v2, prod -> v3
```

Open http://localhost:5173 and sign in as `operator` or `viewer` with the passwords you set in `.env`. Start over at any time with `npm run demo:reset` (then `npm run demo:setup`).

## Test

```bash
npm test            # unit and integration tests (core, backend, frontend)
npm run test:e2e    # browser tests against the running stack
```

Details and a manual checklist are in [docs/TESTING.md](docs/TESTING.md).

## Security notes

- Passwords are bcrypt hashes. Sessions are signed JWTs in an httpOnly, SameSite=strict cookie. Failed logins are rate-limited.
- Roles are enforced on the server; hiding a button is not a control.
- Commit ids are validated as hex before reaching git, and all processes are started without a shell.
- Images are built from the commit's own files (`git archive`), not the working tree.
- **The API needs Docker access, which is effectively root on the host.** Run it only on a machine you control, as in this demo. It is intentionally not packaged as a container, because that would mean mounting the Docker socket into it.

## Known limits

- Rollback restores code, not data. Destructive migrations are detected and block a rollback, but a release that applies one and then fails leaves the database changed; the tool reports this.
- The migration check reads Prisma's SQL with pattern rules. It is conservative but not a SQL parser; unusual statements may be missed.
- One API instance; deployments are serialized per environment in that process and in the database.
- Environments are the two Docker Compose stacks in `envs/`. Pointing the tool at real infrastructure is out of scope.
