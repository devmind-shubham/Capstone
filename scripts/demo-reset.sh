#!/usr/bin/env bash
# Resets the demo to a clean slate:
#   - removes the sample environments' containers, databases (volumes) and images
#   - recreates the demo git repository
#   - clears deployment history in the control database
# Afterwards, start the API and run `npm run demo:setup`.
#
# This deletes the sample databases' data and the deployment history. It does not touch
# users, the audit log, or anything outside the "rollback-envs" Compose project.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [ ! -f .env ]; then echo "error: .env not found (copy .env.example)" >&2; exit 1; fi
set -a; . ./.env; set +a

# Same variable the API uses, e.g. DOCKER_COMMAND="sudo -n -u me docker".
read -r -a DOCKER <<< "${DOCKER_COMMAND:-docker}"
COMPOSE=("${DOCKER[@]}" compose -p rollback-envs -f envs/docker-compose.yml --env-file .env)

echo "Stopping sample environments and deleting their databases..."
"${COMPOSE[@]}" down -v --remove-orphans

IMAGES="$("${DOCKER[@]}" images sample-app -q | sort -u)"
if [ -n "$IMAGES" ]; then
  echo "Removing sample-app images..."
  # shellcheck disable=SC2086
  "${DOCKER[@]}" rmi -f $IMAGES >/dev/null
fi

rm -f envs/.deploy-state.env
rm -rf demo-repo
scripts/create-demo-repo.sh

echo "Starting databases..."
"${COMPOSE[@]}" up -d staging-db prod-db

echo "Clearing deployment history..."
(cd backend && CONTROL_DATABASE_URL="$CONTROL_DATABASE_URL" npx tsx src/reset-demo.ts)

echo
echo "Done. Start the API, then run: npm run demo:setup"
