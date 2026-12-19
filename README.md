# Rollback Console

A web app that rolls a GitHub branch back to a commit by opening a **pull request**. Reviewers approve and merge it on GitHub, and your own CI/CD deploys it. The tool never merges, force-pushes, or rewrites history.

## What it does

1. Connect a GitHub personal access token (stored encrypted, never shown again).
2. Pick a repository and branch, enter a commit id, and preview the impact: commits that will be undone, files that change, and warnings (migration files, destructive SQL, workflow files).
3. Create the pull request. It contains one commit with the branch head as parent and the target commit's files as content. "Keep migration files" (on by default) leaves database migrations as they are on the branch.
4. The dashboard keeps a snapshot of the commits each rollback undid, and refreshes the PR status (open, merged, closed) every 10 seconds.

Roles: **operator** (connect, preview, create) and **viewer** (read-only). Every action is written to the audit log.

## Layout

| Folder | Purpose |
|---|---|
| `rollback-core/` | GitHub client, preview, PR creation, SQL safety rules. No web code. |
| `backend/` | Express API, Prisma/PostgreSQL, auth, encrypted token storage, PR status sync. |
| `frontend/` | React + Vite + TypeScript UI (light/dark, react-query with optimistic updates). |
| `tests/` | Playwright end-to-end checks and a fake GitHub server for offline tests. |

## First-time setup

Requires Node 20+ and PostgreSQL.

```bash
npm install
cp .env.example .env          # then fill in the values
openssl rand -hex 32          # paste the output as TOKEN_ENCRYPTION_KEY
npm run build --workspace @capston/rollback-core
npm run db:migrate
npm run db:seed               # creates the operator and viewer users
```

## Run

```bash
npm run dev:api   # API on http://localhost:4000
npm run dev:web   # UI on http://localhost:5173
```

Sign in as `operator` or `viewer` with the seed passwords from `.env`, open **GitHub**, and paste a token. A fine-grained token limited to your repositories works best, with *Contents* and *Pull requests* set to read and write.

## Test

```bash
npm run typecheck
npm test            # core, backend and frontend unit/API tests (fake GitHub, no network)
npm run test:e2e    # Playwright against the running app (start both servers first)
```

The backend tests use the same database as development but only touch their own test user and `octo/*` repositories.

Optional live test: set `GITHUB_TEST_TOKEN` and `GITHUB_TEST_REPO` (a throwaway repo with at least 2 commits) in `.env`. It opens a real PR, then deletes its branch. It never merges.

## Security notes

- Tokens are encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`) and never sent back to the browser. Losing the key makes stored tokens unreadable; users reconnect.
- Sessions are httpOnly, SameSite=strict cookies. Failed logins are rate limited.
- Roles are enforced on the server. Repository and commit inputs are validated; the token is only ever sent to the configured GitHub API origin.

## Known limits

- API-created commits are unsigned, so repositories that require signed commits will refuse the PR.
- A token needs the *Workflows* permission if the rollback changes `.github/workflows/`.
- Organisation policies or SSO can block a token.
- GitHub compare responses are limited (about 250 commits and 300 files); very long rollbacks are truncated and marked as such.
- The SQL safety scan is advisory and heuristic.
- The tool cannot see whether a merged rollback has been deployed.
