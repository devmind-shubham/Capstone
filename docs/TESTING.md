# Testing guide

## Start

```bash
npm run dev:api   # terminal 1
npm run dev:web   # terminal 2
```

Open http://localhost:5173 and sign in as `operator` (password `SEED_OPERATOR_PASSWORD` in `.env`).

## Manual checklist

1. **GitHub** → paste a token → Connect. Your GitHub username appears.
2. **New rollback** → choose a repository with at least 3 commits, a branch, and an older commit id → **Preview impact**. Check the commit list, files, and warnings. Toggle "Keep database migration files" and watch the file list change.
3. **Create pull request**. A PR named `rollback/<branch>-to-<sha>` opens on GitHub; the branch itself is unchanged.
4. **Rollbacks** shows it as "Waiting for review". Merge or close the PR on GitHub; the status changes within about 10 seconds.
5. Create the same rollback again: it is refused because the PR is already open.
6. Sign in as `viewer`: the dashboard and audit log are readable, but New rollback and GitHub have no controls.
7. **Audit log** lists connect, preview, and PR creation.

## Automated

```bash
npm run typecheck
npm test
npm run test:e2e
```
