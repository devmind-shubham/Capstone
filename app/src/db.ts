import { PrismaClient } from "@prisma/client";

// One client per process. Connection string comes from DATABASE_URL.
export const prisma = new PrismaClient();
