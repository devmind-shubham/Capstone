-- CreateEnum
CREATE TYPE "PrState" AS ENUM ('open', 'merged', 'closed');

-- CreateEnum
CREATE TYPE "CreationStatus" AS ENUM ('creating', 'created', 'failed');

-- CreateTable
CREATE TABLE "github_connections" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "github_login" TEXT NOT NULL,
    "token_encrypted" TEXT NOT NULL,
    "token_expires_at" TIMESTAMP(3),
    "last_verified_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "github_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pr_rollbacks" (
    "id" SERIAL NOT NULL,
    "actor" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "branch" TEXT NOT NULL,
    "target_sha" TEXT NOT NULL,
    "head_sha_at_creation" TEXT NOT NULL,
    "keep_migrations" BOOLEAN NOT NULL,
    "title" TEXT NOT NULL,
    "status" "CreationStatus" NOT NULL DEFAULT 'creating',
    "error" TEXT,
    "rollback_branch" TEXT,
    "pr_number" INTEGER,
    "pr_url" TEXT,
    "pr_state" "PrState" NOT NULL DEFAULT 'open',
    "pr_merged_at" TIMESTAMP(3),
    "pr_closed_at" TIMESTAMP(3),
    "last_synced_at" TIMESTAMP(3),
    "sync_error" TEXT,
    "commit_count" INTEGER NOT NULL,
    "files_changed" INTEGER NOT NULL,
    "lines_restored" INTEGER NOT NULL,
    "lines_removed" INTEGER NOT NULL,
    "commits_truncated" BOOLEAN NOT NULL,
    "commits" JSONB NOT NULL,
    "warnings" JSONB NOT NULL,
    "files" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pr_rollbacks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "repo_settings" (
    "id" SERIAL NOT NULL,
    "repo" TEXT NOT NULL,
    "migration_patterns" TEXT[],
    "updated_by" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "repo_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "github_connections_user_id_key" ON "github_connections"("user_id");

-- CreateIndex
CREATE INDEX "pr_rollbacks_repo_created_at_idx" ON "pr_rollbacks"("repo", "created_at");

-- CreateIndex
CREATE INDEX "pr_rollbacks_pr_state_idx" ON "pr_rollbacks"("pr_state");

-- CreateIndex
CREATE UNIQUE INDEX "repo_settings_repo_key" ON "repo_settings"("repo");

-- AddForeignKey
ALTER TABLE "github_connections" ADD CONSTRAINT "github_connections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
