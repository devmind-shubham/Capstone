# Rollback Console

> Roll a GitHub branch back to a known-good commit by opening a **reviewable pull request**. No force-push, no rewritten history, no direct merge.

**Capstone project** · Author: Shubham Khamkarhatti · Built with TypeScript (React, Express, Prisma/PostgreSQL) and Claude as an AI pair-programmer.

📑 **Final presentation:** [PowerPoint](docs/Rollback-Console-Final-Presentation.pptx) · [PDF copy](docs/Rollback-Console-Final-Presentation.pdf)

---

## 1. Problem statement

When a release goes wrong, teams need to get back to the last good version fast. Today that usually means someone with the right Git skills runs `git revert` or `git reset --hard` + `git push --force` under pressure. This is risky:

| Pain point | Consequence |
|---|---|
| Force-push or history rewrite on a shared branch | Lost commits, broken clones, no record of what happened |
| Rollback bypasses code review | Unreviewed changes reach production during an incident |
| Reverting code blindly also reverts **database migration files** | Code and schema disagree; environments that already ran the migration break |
| No visibility into *what* a rollback undoes | Engineers discover side effects after the fact |
| No audit trail | Hard to answer "who rolled back what, and why?" |

**Objective:** give engineers a safe, guided, auditable way to roll back a branch, using the review and CI/CD process the team already has.

## 2. Solution overview

Rollback Console is a web app that turns "go back to commit X" into a **pull request**:

1. **Connect GitHub** with a fine-grained personal access token (stored encrypted, never shown again).
2. **Pick** a repository, a branch and a target commit.
3. **Preview the impact** (read-only): commits that will be undone, files that change (delete / restore / revert / kept), line counts, and warnings for migration files, destructive SQL and workflow files.
4. **Create the PR.** It holds exactly one new commit whose parent is the current branch head and whose content is the target commit's files. Reviewers approve and merge it on GitHub; your own CI/CD deploys it.
5. **Track it.** The dashboard keeps a snapshot of the commits each rollback undid and refreshes PR status (open / merged / closed) every 10 seconds. Every action lands in the audit log.

### Key features

| Feature | How it works |
|---|---|
| **Non-destructive rollback** | Uses the GitHub Git Data API (blob/tree/commit/ref). The new commit is a child of the branch head, so history is only ever appended. |
| **Impact preview** | Compares target → head; classifies each file as `delete`, `restore`, `revert` or `kept`. Nothing is written to GitHub during preview. |
| **Migration protection** | "Keep migration files" (on by default) leaves files matching per-repo glob patterns exactly as on the branch, so applied migrations are not undone. |
| **SQL safety scan** | Heuristic rules flag `DROP TABLE/COLUMN`, `TRUNCATE`, `DELETE FROM`, renames, type changes, `SET NOT NULL`, etc. in migration files. Advisory; operators must acknowledge warnings. |
| **Stale-preview guard** | The PR is refused if the branch moved after the preview (`expectedHeadSha`). |
| **Duplicate guard** | Refuses a second open PR for the same rollback and links the existing one; picks a new branch name if an old one is left over. |
| **Clean failure** | If the PR cannot be opened, the temporary branch is deleted. |
| **Roles & audit** | `operator` (connect, preview, create) vs `viewer` (read-only), enforced on the server. Every action is written to the audit log. |
| **Status tracking** | Snapshot of undone commits + live PR state, even after the branch moves on. |

### Screenshots

> Captured from the real UI running against a mocked API (sample repository `acme/shop`) so no private repository data is shown.

| Sign in | Dashboard |
|---|---|
| ![Login](docs/screenshots/01-login.png) | ![Dashboard](docs/screenshots/02-dashboard.png) |

| GitHub connection | New rollback |
|---|---|
| ![GitHub](docs/screenshots/03-github-connection.png) | ![Form](docs/screenshots/04-new-rollback-form.png) |

**Impact preview** (commits undone, files changed, warnings, migration toggle):

![Preview](docs/screenshots/05-preview-impact.png)

| Audit log | Dark mode |
|---|---|
| ![Audit](docs/screenshots/06-audit-log.png) | ![Dark](docs/screenshots/07-dashboard-dark.png) |

## 3. Architecture

```mermaid
flowchart LR
  U[Operator / Viewer<br/>React + Vite UI] -->|/api, httpOnly cookie| B[Express API<br/>auth · roles · validation]
  B --> C[rollback-core<br/>GitHub client · preview · PR creation · SQL rules]
  B --> D[(PostgreSQL via Prisma<br/>users · encrypted tokens · rollbacks · audit)]
  C -->|REST, token sent only to configured origin| G[GitHub API]
  G --> PR[Rollback pull request]
  PR -->|review + merge| CI[Your CI/CD]
```

| Folder | Purpose |
|---|---|
| [`rollback-core/`](rollback-core) | Framework-free library: GitHub client, preview, PR creation, SQL safety rules, glob matching. |
| [`backend/`](backend) | Express API, Prisma/PostgreSQL, JWT cookie auth, AES-256-GCM token storage, PR status sync, audit log. |
| [`frontend/`](frontend) | React 19 + Vite + TypeScript UI (light/dark, react-query with optimistic updates, lazy-loaded pages). |
| [`tests/`](tests) | Playwright end-to-end checks and a fake GitHub server for offline tests. |
| [`docs/`](docs) | Presentation, testing guide, screenshots. |

### How the PR is built (`rollback-core/src/github/pr.ts`)

1. Re-read the branch head; refuse if it differs from the previewed head.
2. Take the **target commit's tree**. If "keep migrations" is on, overlay migration paths from the head's tree (add/modify/delete entries) via `createTree`.
3. If the resulting tree equals the head's tree → "nothing to roll back".
4. Refuse if an open PR already exists for `rollback/<branch>-to-<sha>`.
5. `createCommit(tree, parents=[head])` → `createRef(rollback/…)` → `createPull`. On failure, delete the new ref.

### API summary

| Method & path | Role | Purpose |
|---|---|---|
| `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me` | any | Session (rate-limited login) |
| `GET/PUT/DELETE /api/github/connection` | operator for write | Manage the GitHub token |
| `GET /api/github/repos`, `GET /api/github/repos/:owner/:name/branches` | operator | Choose repository and branch |
| `GET/PUT /api/github/repos/:owner/:name/settings` | operator for write | Per-repo migration patterns |
| `POST /api/pr-rollbacks/preview` | operator | Read-only impact preview |
| `POST /api/pr-rollbacks` | operator | Create the rollback PR |
| `GET /api/pr-rollbacks`, `GET /api/pr-rollbacks/:id` | any | Dashboard data (syncs open PRs) |
| `GET /api/audit` | any | Audit log |
| `GET /api/health` | public | Health check |

## 4. Business impact

- **Lower risk during incidents:** rollbacks become additive, reviewed changes instead of history rewrites.
- **Faster recovery for more people:** an operator needs a few clicks and a commit id, not deep Git expertise. Reviewers see the exact commits and files affected.
- **Fewer schema/code mismatches:** migrations are kept by default and destructive SQL is flagged before it can bite.
- **Compliance & accountability:** every preview and PR creation is audited; PRs carry a table of undone commits and who started the rollback.
- **Fits existing workflow:** branch protection, required reviews and CI/CD keep working because the tool never merges or deploys.
- **Applicable to:** any GitHub-hosted team (microservices, monorepos, regulated environments). It can be extended to GitHub Enterprise via `GITHUB_API_URL`.

## 5. Effort estimation

| Item | Value |
|---|---|
| Calendar effort | ~2 days (commits on 18–19 Dec 2026) |
| Team | 1 developer + AI assistant (Claude) |
| Code size | ~2.9k lines of source (core 0.9k, backend 0.8k, frontend 1.2k) + ~1.5k lines of tests and e2e support |
| Automated tests | 88 test cases: 36 in core (2 live tests are opt-in), 23 backend API, 24 frontend, 5 Playwright e2e |
| AI token consumption | **Estimate, not measured:** ≈ 0.3–0.6 M output tokens and ≈ 10–20 M input tokens (mostly cached context) over iterative sessions |
| AI cost | **Estimate:** roughly USD 15–30 at typical Sonnet-class list prices. Replace with billing-dashboard figures if exact numbers are needed |

Details and assumptions are in the [presentation](docs/Rollback-Console-Final-Presentation.pptx).

## 6. Challenges and learnings

| Challenge | How it was handled |
|---|---|
| Scope too risky in v1 (direct deploy/rollback and auto-revert) | Pivoted to **pull-request-based** rollback: the tool never merges, deploys or force-pushes; demo environments were removed. |
| Rolling back without rewriting history | Built the commit via the Git Data API with the head as parent and the target's tree as content. |
| Reverting code but not already-applied migrations | "Keep migration files" with per-repo glob patterns, plus SQL safety scan and warnings. |
| Branch moving between preview and create | `expectedHeadSha` check; duplicate-PR detection; branch-name collision retry; orphan-branch cleanup. |
| Untrusted text in PR body (`@mentions`, Markdown tables) | Sanitised commit text; body size capped at 60k characters. |
| Handling secrets | AES-256-GCM encryption at rest, token never returned to the browser, token only sent to the configured API origin. |
| GitHub API limits (~250 commits / 300 files) | Results flagged as truncated and shown as such. |
| Testing GitHub flows without network | Fake GitHub server and injected client; optional live test against a throwaway repo. |

**Key learnings:** shrink the blast radius first (PRs over direct writes); make safety checks visible instead of silent; test failure paths (moved branch, duplicates, permissions) as carefully as the happy path; AI accelerates delivery most when paired with tight specs and automated tests.

## 7. Group members

| Member | Contribution |
|---|---|
| Shubham Khamkarhatti | Solo project: problem definition, architecture, rollback-core library, backend API and database, React UI, tests, documentation. AI assistance: Claude. |

---

## Getting started

Requires **Node 22+** (Node 20 runs the API and core, but frontend tests need jsdom 31 which requires Node 22) and PostgreSQL.

```bash
npm install
cp .env.example .env          # then fill in the values
openssl rand -hex 32          # paste the output as TOKEN_ENCRYPTION_KEY
npm run build --workspace @capston/rollback-core
npm run db:migrate
npm run db:seed               # creates the operator and viewer users
```

### Run

```bash
npm run dev:api   # API on http://localhost:4000
npm run dev:web   # UI on http://localhost:5173
```

Sign in as `operator` or `viewer` with the seed passwords from `.env`, open **GitHub**, and paste a token. A fine-grained token limited to your repositories works best, with *Contents* and *Pull requests* set to read and write (*Workflows* too if the rollback touches `.github/workflows/`).

A manual walkthrough is in [docs/TESTING.md](docs/TESTING.md).

### Configuration (`.env`)

| Variable | Purpose |
|---|---|
| `CONTROL_DATABASE_URL` | PostgreSQL for users, connections, rollbacks and audit log |
| `PORT` | API port (default 4000) |
| `SESSION_SECRET` | ≥ 32 chars; signs login sessions |
| `TOKEN_ENCRYPTION_KEY` | 64 hex chars; encrypts stored GitHub tokens |
| `PR_SYNC_INTERVAL_MS` | How often open PRs are re-read from GitHub |
| `GITHUB_API_URL` | Only for GitHub Enterprise |
| `SEED_OPERATOR_PASSWORD`, `SEED_VIEWER_PASSWORD` | Passwords (≥ 12 chars) for `npm run db:seed` |
| `GITHUB_TEST_TOKEN`, `GITHUB_TEST_REPO` | Optional live test |

### Test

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

## Future work

GitHub App authentication instead of personal tokens, deployment-status visibility, Slack/Teams notifications, signed commits, multi-user/SSO management.
