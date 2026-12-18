# Rollback Tool: Project Plan

> Note: The team chose a web app as the main interface. The current stack and build plan is in [WEBAPP_PLAN.md](WEBAPP_PLAN.md). This file keeps the general goals, scope, and benefits.

Written for: the project team and the course supervisor.

## 1. Goal

Roll a service in staging or production back to a previously deployed commit with one command. Before rolling back, the tool checks whether the rollback is safe, and it records what was done.

## 2. Scope

**In scope**
- Rollback of code and the running image to a commit that was deployed before.
- Pre-rollback checks: image exists, migrations compatible, config keys match.
- Deployment history and audit log per environment.
- Dry-run mode, confirmation for production, and automatic reversal if health checks fail.

**Out of scope**
- Undoing data changes or external side effects (emails, payments, webhooks).
- Rolling back infrastructure (Terraform) or installed mobile apps.
- Real company production systems.

## 3. Phases and timeline (about 6 weeks)

| Week | Work | Output |
|---|---|---|
| 1 | Research and design: pick the target app, define checks, draw architecture | Design notes |
| 2 | Sample app with 3-4 migrations; staging and prod environments | Running environments |
| 3 | Build an image per commit; deploy a chosen commit to an environment | Working deploy |
| 4 | Rollback command, health checks, automatic reversal on failure | Working rollback |
| 5 | Safety checks (migrations, config keys), dry-run, confirmation, audit log | Safe rollback |
| 6 | Tests for each scenario, demo video, final report | Final submission |

## 4. Architecture

```
  CLI: rollback --env prod --commit <sha>
        |
        |-- 1. Validate: commit was deployed here before? image exists?
        |-- 2. Check: migrations and config compatible with target?
        |-- 3. Confirm (prod only) or show dry-run report
        |-- 4. Deploy image for <sha>, run health checks
        |        '-- fail -> automatically return to previous version
        '-- 5. Write deployment record (who, what, when, result)
```

Components:
- **Web app** (see WEBAPP_PLAN.md): the main interface. A CLI can be added later.
- **Sample app**: a small service with a database and several migrations.
- **Deployment store**: PostgreSQL (via Prisma) recording every deploy and rollback.
- **Environments**: Docker Compose stacks for staging and production. A hosted platform (GitHub or GitLab environments) can be added later.

## 5. Benefits

**For engineers**
- One command replaces several manual steps during an incident.
- Lower risk of deploying the wrong commit or the wrong config.

**For the team**
- Consistent rollback procedure across environments.
- Clear audit trail of who rolled back what, and when.

**For the business**
- Shorter outages: rollback time drops from tens of minutes to a few minutes.
- Fewer data incidents, because the migration check blocks risky rollbacks.

**For the project report**
- Measurable results: rollback time, number of unsafe rollbacks blocked, number of failed rollbacks reversed automatically.

## 6. Where the tool automates work

| Manual step today | What the tool automates |
|---|---|
| Finding the last good version | Reads the deployment history |
| Checking that the image exists | Verifies the image tag before deploying |
| Checking migrations by reading code | Detects irreversible migrations between versions |
| Comparing config settings | Compares config keys between versions |
| Deploying and watching logs | Deploys, runs health checks, reverses automatically on failure |
| Recording what happened | Writes an audit entry for every action |
| Writing an incident note | Generates a deployment summary |

## 7. What the tool does not replace

- Human judgment on data-loss decisions. The tool blocks or warns; a person decides.
- Feature flags and traffic switching, which are often faster. The tool can work alongside them.
- Good migration design. The tool detects risk, but teams still need expand-and-contract migrations.

## 8. Success criteria

- Rolls back a sample deploy in under 2 minutes.
- Blocks a rollback across a destructive migration and explains why.
- Reverses itself when a health check fails.
- Every action appears in the audit log.
- Demonstrated on at least 4 test scenarios.

## 9. Risks

| Risk | Mitigation |
|---|---|
| Image for the old commit is missing | Keep images per commit; fail early with a clear message |
| Migration check misses a risky change | Test with known-bad migrations; state the limit in the report |
| Hosted platform account or billing blocks the project | Use the local Docker setup |
| Scope grows too large | Keep the MVP list fixed; treat extras as stretch goals |

## 10. Open decisions

- Target platform: local Docker only, or GitHub/GitLab for the pipeline.
- Language and framework of the sample app (default: Node.js with Express).
- Whether the course requires a specific language for the tool.
