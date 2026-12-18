-- AlterTable
ALTER TABLE "deployments" ADD COLUMN     "detail" JSONB,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'deploy',
ADD COLUMN     "previous_commit" TEXT;

-- AlterTable
ALTER TABLE "environments" ADD COLUMN     "protected" BOOLEAN NOT NULL DEFAULT false;
