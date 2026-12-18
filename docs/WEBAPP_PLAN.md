# Rollback Web App: Plan and Build Guide

Written for: the project team and the course supervisor.

## 1. Goal

A web application where an engineer can see every environment (staging, production), pick a previously deployed commit, check whether rolling back to it is safe, and roll back with a confirmation step. Every action is recorded in an audit log.

## 2. Scope

**In scope**
- Dashboard showing each environment's current version, health, and last deploy.
- Deployment history per environment.
- Rollback flow: choose environment, choose commit, run safety checks, confirm, deploy, watch health checks.
- Safety checks: the target image exists, no destructive migration lies between the versions, config keys match.
- Automatic return to the previous version if health checks fail after a rollback.
- Login with two roles: viewer (read only) and operator (can roll back).
- Audit log page.

**Out of scope**
- Undoing data changes or external side effects (emails, payments, webhooks).
- Infrastructure changes (Terraform) and mobile apps.
- Real company production systems. Use the sample environments in this project.
- Git hosting and CI pipelines. These are inputs to the app, not built by it.

## 3. Key design decision

The web app is the main interface. The rollback logic lives in a **separate TypeScript module** (`rollback-core`) with no web code in it. The web backend calls that module. This keeps the logic testable on its own, and a command-line interface can be added later with little work.

Because the web app can trigger deployments, it needs authentication and an audit trail from the start. A rollback button without login would be a serious security hole.

## 4. Architecture

```
 Browser (React)
     |  HTTPS / JSON
     v
 Backend API (Node.js, Express)  ----->  Auth (sessions, roles)
     |
     +--> Rollback core (TypeScript module)
     |       |-- checks: image, migrations, config
     |       |-- deploy via Docker Compose
     |       '-- health checks + automatic revert
     |
     +--> Database (PostgreSQL)
             |-- users, environments, deployments, audit_log

 Sample environments (Docker Compose):
   staging  -> sample app v-X
   prod     -> sample app v-Y
```

## 5. Technology stack

| Layer | Choice | Why |
|---|---|---|
| Frontend | React with Vite and TypeScript | Common, well documented, good tooling |
| Backend API | Node.js with Express and TypeScript | Same language as the frontend; widely used |
| Rollback core | TypeScript module | Testable without the web layer; used by the API |
| Database | PostgreSQL (run with Docker Compose) | Transactions and relational queries for records and checks |
| Database schema, migrations, and access | Prisma (schema.prisma, Prisma Migrate, Prisma Client) | Typed queries; the migration check reads the generated SQL files; Prisma Studio for demos |
| Deploy target | Docker Compose | Two environments on one machine |
| Auth | Session login with password hashing (bcrypt) | Enough for a two-role demo |
| Tests | Vitest (core, API with Supertest, and React components), Playwright (end-to-end) | One unit-test runner across the project |
| Packaging | Docker Compose for the whole stack | One command starts everything |

If the course requires a different language, the same structure works with other frameworks. Tell me and I'll update this section.

## 6. Data model

| Table | Main fields |
|---|---|
| `users` | id, username, password_hash, role (viewer or operator) |
| `environments` | name (staging or prod), compose_file, health_url, current_commit |
| `deployments` | id, environment, commit_sha, image_tag, status, actor, started_at, finished_at, reason |
| `audit_log` | id, actor, action, environment, commit_sha, result, timestamp |

## 7. API endpoints

| Method and path | Purpose | Role |
|---|---|---|
| `POST /api/auth/login` | Log in, start session | Anyone |
| `GET /api/environments` | List environments and current versions | Viewer |
| `GET /api/environments/{env}/deployments` | Deployment history | Viewer |
| `GET /api/environments/{env}/candidates` | Commits that can be rolled back to | Viewer |
| `POST /api/rollbacks/check` | Run safety checks, return a report (no change made) | Operator |
| `POST /api/rollbacks` | Perform rollback; requires confirmation text | Operator |
| `GET /api/audit` | Audit log | Viewer |

## 8. Pages (frontend)

1. **Login.**
2. **Dashboard:** one card per environment with current version, health status, and last deploy time.
3. **Environment detail:** deployment history and the rollback button.
4. **Rollback wizard:** pick a commit, see the safety report (pass, warning, or block with reasons), type the environment name to confirm, then watch progress.
5. **Audit log:** filterable table.

## 9. Rollback flow

1. User selects environment and target commit.
2. Backend runs checks and returns a report. Any **block** stops the flow. Any **warning** requires an explicit acknowledgement.
3. For production, the user must type the environment name to confirm.
4. Backend marks the deployment as `in_progress`, deploys the image for the target commit, and runs health checks for a fixed time.
5. If health checks pass, the deployment is marked `succeeded` and the environment's current version is updated.
6. If they fail, the previous version is redeployed automatically and the deployment is marked `reverted`.
7. Every step writes an audit entry.

## 10. Security requirements

- Passwords stored hashed, never in plain text.
- Operators only can call rollback endpoints; the server enforces this, not the frontend.
- Secrets (database password, session key) read from environment variables, never committed.
- Backend only reaches Docker through a restricted interface. Mounting the Docker socket gives root-level access on the host, so note this as a risk in the report and keep the demo on a local machine.
- Rate-limit login attempts.

## 11. Tools and accounts needed

**Software to install**
- Node.js 20 or newer, with npm or pnpm
- PostgreSQL 16 (runs in Docker Compose; install locally only if you want a client such as psql)
- Docker Desktop (or Docker Engine) and Docker Compose
- Git
- A code editor (VS Code recommended)
- A browser for testing (Chrome or Firefox)

**Optional**
- GitHub account, if you later connect a real pipeline
- Playwright browsers (installed by the Playwright tool)

**Knowledge the team needs**
- Basics of JavaScript or TypeScript, Node.js, and SQL (PostgreSQL)
- How HTTP APIs and JSON work
- How Docker and Docker Compose run containers
- Basic Git (commit, tag, checkout)

## 12. Folder structure

```
capston/
├── docs/
│   ├── PLAN.md               # general plan
│   └── WEBAPP_PLAN.md        # this file
├── app/                      # sample service being rolled back
│   ├── src/
│   ├── prisma/
│   │   └── migrations/       # sample app's own Prisma migrations (3+, one destructive)
│   └── Dockerfile
├── rollback-core/            # rollback logic in TypeScript (no web code)
│   ├── src/
│   │   ├── checks/           # migration, image, config checks
│   │   ├── deploy/           # docker compose deploy and health checks
│   │   └── store/            # deployment records
│   └── test/
├── backend/                  # Express API in TypeScript
│   ├── src/
│   │   ├── api/
│   │   └── auth/
│   ├── prisma/
│   │   ├── schema.prisma     # data model
│   │   └── migrations/       # Prisma Migrate SQL files (read by the migration check)
│   └── test/
├── frontend/                 # React app
│   └── src/
├── envs/
│   ├── staging/              # compose file and env config
│   └── prod/
├── tests/
│   ├── core/
│   ├── backend/
│   └── e2e/
├── docker-compose.yml        # starts the whole demo
└── README.md
```

## 13. Build steps

**Week 1: Design and setup**
- Install all tools in section 11.
- Create the sample app with at least 3 migrations, one of them destructive.
- Create the folder structure above.
- Write the first version of the data model in `schema.prisma` and create the first migration.

**Week 2: Environments and images**
- Build the sample app into a Docker image tagged with the commit SHA.
- Start staging and prod with Docker Compose.
- Deploy two different commits manually to prove the process works.

**Week 3: Rollback core**
- Implement deploy and health checks in `rollback-core`.
- Implement automatic revert on failed health checks.
- Write unit tests for each function.

**Week 4: Safety checks**
- Implement image, migration, and config checks.
- Return a report with pass, warning, and block results.
- Test with the destructive migration (must be blocked) and a safe one (must pass).

**Week 5: Backend and auth**
- Build the Express endpoints from section 7.
- Add login, roles, and the audit log.
- Test the endpoints, including that viewers cannot roll back.

**Week 6: Frontend**
- Build the pages from section 8.
- Connect them to the API.
- Add the confirmation step for production.

**Week 7: Testing and demo**
- Run end-to-end tests for the main flow and at least four failure scenarios.
- Record a demo video.
- Finish the report: design, results (rollback time, blocked unsafe rollbacks, automatic reverts), and limits.

Eight weeks in total, one more than the CLI-first plan, because of the login and frontend work.

## 14. Testing plan

| Test type | What it covers |
|---|---|
| Unit (Vitest) | Each check, deploy function, and health-check logic |
| API (Vitest + Supertest) | Endpoints, roles, rejected requests |
| Frontend (Vitest) | Components and the confirmation step |
| End-to-end (Playwright) | Login, safe rollback, blocked rollback, automatic revert |

Scenarios that must pass before the demo:
1. Safe rollback succeeds.
2. Rollback across a destructive migration is blocked.
3. Rollback fails its health check and reverts automatically.
4. Viewer cannot call the rollback endpoint.
5. Every action appears in the audit log.

## 15. Deliverables

- Working web app and sample environments.
- Source code with a README to run it in one command.
- Test results for each scenario in section 14.
- Demo video.
- Final report: design, results, and limits (data changes and side effects are not covered).

## 16. Risks

| Risk | Mitigation |
|---|---|
| Scope grows (dashboard, auth, rollback all at once) | Build the rollback core first, then add the web layer |
| Docker socket gives too much access | Keep the demo local; state the risk in the report |
| Safety checks miss a risky change | Test with known-bad migrations; state the limit |
| Frontend takes too long | Use simple styling from a component library; focus on function |
| Team unfamiliar with React or Express | Start with the backend and the tests; add the frontend last |

## 17. Open decisions

- Confirm the stack in section 5, or name the one the course requires.
- Confirm the sample app's language (default: Node.js with Express).
- Confirm whether the CLI from `docs/PLAN.md` is still wanted as a second interface.

## 18. As built

This section records where the finished project differs from the plan above. The sections above are the original plan; this one is what exists.

**Built as planned**
- Rollback core in TypeScript with no web code; Express API; React + Vite + TypeScript console; PostgreSQL with Prisma; Docker Compose environments; session login with viewer and operator roles; audit log; confirmation for production; automatic revert on failed health checks; Vitest, Supertest, and Playwright tests.

**Changed**
- **Per-commit images, deployed by the tool.** The plan assumed a pipeline produced the images. The tool builds `sample-app:<full commit id>` itself from `git archive`, and Compose runs it. A rollback requires the image to exist; a forward deploy builds it.
- **Demo repository.** The deployed app lives in a throwaway git repository (`demo-repo/`, created by `scripts/create-demo-repo.sh`) with tagged versions, so the project's own repository is never touched.
- **CLI dropped.** The web app is the only interface.
- **Backend Prisma client** is generated into `backend/src/generated/prisma` so it does not collide with the sample app's client.

**Added beyond the plan**
- **Deploy gate:** a forward deploy that would apply a destructive migration needs an acknowledgement, because it makes later rollbacks unsafe.
- **Deploy cannot bypass the rollback check:** a "deploy" of a commit that lacks migrations the database already has is treated as a rollback and gets the same safety check.
- **Failed-release note:** when a release is reverted, the steps say which database migrations it left behind.
- **Live health and drift** on the dashboard (the running commit versus the recorded one).
- **Crash recovery:** deployments left in progress by a crashed API are marked failed on start.
- **Demo tooling:** `npm run demo:reset` and `npm run demo:setup`.

**Not built**
- **Config-key check** (compare configuration keys between versions). The sample app has a single setting, so there was nothing meaningful to compare.
- **Root `docker-compose.yml` that starts the control plane.** The API needs Docker access; running it in a container would mean mounting the Docker socket into it, which the security section warns against. It runs on the host.
- **CI pipeline** (GitHub Actions) and real cloud environments.
- **Demo video and written report**; these are yours to produce. The history table records each rollback's duration for the report.

**Results against the success criteria (section 8)**
- Rolls back a sample deploy in under 2 minutes: yes, 17 seconds measured (17.2 to 17.3 s over three rollbacks).
- Blocks a rollback across a destructive migration and explains why: yes.
- Reverses itself when a health check fails: yes. The faulty release is given 60 seconds to become healthy; the whole revert took 89 to 111 seconds (the longer ones included building the image).
- Every action appears in the audit log: yes.
- At least 4 scenarios demonstrated: yes, 9 browser tests plus 77 unit and integration tests.
