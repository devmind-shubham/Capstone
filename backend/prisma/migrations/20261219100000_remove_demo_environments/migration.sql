-- DropForeignKey
ALTER TABLE "deployments" DROP CONSTRAINT "deployments_environment_fkey";

-- DropTable
DROP TABLE "deployments";

-- DropTable
DROP TABLE "environments";

-- DropEnum
DROP TYPE "DeploymentStatus";

