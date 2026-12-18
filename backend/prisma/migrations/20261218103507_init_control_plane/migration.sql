-- CreateEnum
CREATE TYPE "Role" AS ENUM ('viewer', 'operator');

-- CreateEnum
CREATE TYPE "DeploymentStatus" AS ENUM ('in_progress', 'succeeded', 'failed', 'reverted', 'rolled_back');

-- CreateTable
CREATE TABLE "users" (
    "id" SERIAL NOT NULL,
    "username" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "environments" (
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "health_url" TEXT NOT NULL,
    "database_env_var" TEXT NOT NULL,
    "current_commit" TEXT,

    CONSTRAINT "environments_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "deployments" (
    "id" SERIAL NOT NULL,
    "environment" TEXT NOT NULL,
    "commit_sha" TEXT NOT NULL,
    "status" "DeploymentStatus" NOT NULL,
    "actor" TEXT NOT NULL,
    "reason" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "deployments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log" (
    "id" SERIAL NOT NULL,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "environment" TEXT,
    "commit_sha" TEXT,
    "result" TEXT NOT NULL,
    "detail" JSONB,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "deployments_environment_started_at_idx" ON "deployments"("environment", "started_at");

-- CreateIndex
CREATE INDEX "audit_log_timestamp_idx" ON "audit_log"("timestamp");

-- AddForeignKey
ALTER TABLE "deployments" ADD CONSTRAINT "deployments_environment_fkey" FOREIGN KEY ("environment") REFERENCES "environments"("name") ON DELETE RESTRICT ON UPDATE CASCADE;
