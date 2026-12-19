import { describe, expect, it } from "vitest";
import { analyzeSql } from "../src/index.js";

const SAFE_ADD = `ALTER TABLE "items" ADD COLUMN "description" TEXT;`;
const DROP_COL = `/*
  Warnings:
  - You are about to drop the column \`description\` on the \`items\` table.
*/
-- AlterTable
ALTER TABLE "items" DROP COLUMN "description";`;

const sqlFor: Record<string, string> = {
  "001_init": `CREATE TABLE "items" ("id" SERIAL PRIMARY KEY, "name" TEXT NOT NULL);`,
  "002_add_description": SAFE_ADD,
  "003_drop_description": DROP_COL,
};

const readSql = (m: string) => {
  if (!(m in sqlFor)) throw new Error(`missing ${m}`);
  return sqlFor[m];
};

describe("analyzeSql", () => {
  it("flags DROP COLUMN as blocking", () => {
    const f = analyzeSql("m", DROP_COL);
    expect(f.some((x) => x.severity === "block" && /DROP COLUMN/i.test(x.statement))).toBe(true);
  });

  it("does not flag a plain ADD COLUMN", () => {
    expect(analyzeSql("m", SAFE_ADD)).toEqual([]);
  });

  it("ignores destructive words inside comments", () => {
    expect(analyzeSql("m", "-- DROP TABLE users\nCREATE TABLE a (id INT);")).toEqual([]);
  });

  it("warns on NOT NULL column added without a default", () => {
    const f = analyzeSql("m", `ALTER TABLE "items" ADD COLUMN "code" TEXT NOT NULL;`);
    expect(f.map((x) => x.severity)).toEqual(["warn"]);
  });

  it("does not warn when a default is given", () => {
    expect(analyzeSql("m", `ALTER TABLE "items" ADD COLUMN "code" TEXT NOT NULL DEFAULT '';`)).toEqual([]);
  });

  it("blocks column type changes", () => {
    const f = analyzeSql("m", `ALTER TABLE "items" ALTER COLUMN "id" SET DATA TYPE BIGINT;`);
    expect(f.some((x) => x.severity === "block")).toBe(true);
  });
});
