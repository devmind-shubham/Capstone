#!/usr/bin/env bash
# Creates a throwaway git repository with four versions of the sample app, used to
# demonstrate deploys and rollbacks. It is separate from this project's own repository.
#
# Tags:
#   v1         items API (migration 1)
#   v2         adds an optional description (migration 2, safe to roll back over)
#   v3         drops the description column (migration 3, destructive: blocks rollbacks past it)
#   v4-faulty  built on v2, no migration; /health always fails (triggers the automatic revert)
#
# The faulty release has no migration on purpose: trying it leaves the database untouched,
# so it can be demonstrated again and again.
#
# Usage: scripts/create-demo-repo.sh [destination]   (default: ./demo-repo)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/app"
DEST="${1:-$ROOT/demo-repo}"

if [ -e "$DEST" ]; then
  echo "error: $DEST already exists. Remove it first if you want a fresh demo repository." >&2
  exit 1
fi

migration_dir() { ls "$SRC/prisma/migrations" | grep -- "_$1\$" | head -n 1; }
M1="$(migration_dir init_items)"
M2="$(migration_dir add_item_description)"
M3="$(migration_dir drop_item_description)"
for m in "$M1" "$M2" "$M3"; do
  [ -n "$m" ] || { echo "error: expected sample migrations not found in $SRC/prisma/migrations" >&2; exit 1; }
done

mkdir -p "$DEST/app/src" "$DEST/app/prisma/migrations"
cd "$DEST"
git init -q -b main
git config user.name "Demo Author"
git config user.email "demo@example.com"

cp "$SRC/package.json" "$SRC/tsconfig.json" "$SRC/Dockerfile" "$SRC/.dockerignore" app/
cp "$SRC/src/db.ts" "$SRC/src/server.ts" app/src/
cp "$SRC/prisma/migrations/migration_lock.toml" app/prisma/migrations/

schema() {
  local desc="$1"
  cat > app/prisma/schema.prisma <<SCHEMA
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model Item {
  id          Int      @id @default(autoincrement())
  name        String
${desc}  createdAt   DateTime @default(now()) @map("created_at")

  @@map("items")
}
SCHEMA
}

commit() {
  git add -A
  git commit -q -m "$1"
  git tag "$2"
  printf '%-10s %s  %s\n' "$2" "$(git rev-parse HEAD)" "$1"
}

# Lock file so image builds are reproducible.
(cd app && npm install --package-lock-only --no-audit --no-fund --loglevel=error >/dev/null)

# v1
cp -r "$SRC/prisma/migrations/$M1" app/prisma/migrations/
schema ""
commit "v1: items API" v1

# v2: optional description, accepted on create
cp -r "$SRC/prisma/migrations/$M2" app/prisma/migrations/
schema '  description String?
'
python3 - <<'PY'
p = "app/src/server.ts"
s = open(p).read()
old = "const item = await prisma.item.create({ data: { name } });"
new = ('const description = typeof req.body?.description === "string" ? req.body.description : null;\n'
       '  const item = await prisma.item.create({ data: { name, description } });')
assert old in s
open(p, "w").write(s.replace(old, new))
PY
commit "v2: add optional item description" v2

# v3: destructive migration, code goes back to name only
cp -r "$SRC/prisma/migrations/$M3" app/prisma/migrations/
schema ""
cp "$SRC/src/server.ts" app/src/server.ts
commit "v3: remove item description (destructive migration)" v3

# v4: faulty release, branching off v2 so it carries no destructive migration
git checkout -q -b faulty-release v2
python3 - <<'PY'
p = "app/src/server.ts"
s = open(p).read()
old = 'res.json({ status: "ok" });'
assert s.count(old) == 1
open(p, "w").write(s.replace(old, 'res.status(503).json({ status: "unavailable" });'))
PY
commit "v4: faulty release (health check fails)" v4-faulty
git checkout -q main
