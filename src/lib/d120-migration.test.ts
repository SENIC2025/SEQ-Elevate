import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// D120's migration runs while the deployment before it is still serving
// (vercel-build migrates before it builds). It stays safe while it is only
// additive: one transaction that sets its lock timeout first, creates the two
// new tables and their indexes before it locks anything in use, then adds
// their foreign keys, each deleting its rows with the course or the card.

const root = fileURLToPath(new URL("../../", import.meta.url));
const MIGRATIONS = "prisma/migrations";
const D120 = "20261201090000_d120_comp_card_sections";
const read = (file: string) => readFileSync(`${root}${file}`, "utf8");

/** The SQL without comments, every run of whitespace one space, split into statements. */
const statements = read(`${MIGRATIONS}/${D120}/migration.sql`)
  .split("\n")
  .map((line) => line.replace(/--.*$/, ""))
  .join("\n")
  .replace(/\s+/g, " ")
  .split(";")
  .map((s) => s.trim())
  .filter(Boolean);

/** The body of one Prisma model. */
function block(name: string): string {
  const match = new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`).exec(read("prisma/schema.prisma"));
  if (!match) throw new Error(`model ${name} not found`);
  return match[1];
}

describe("D120's migration", () => {
  it("sorts after every other migration", () => {
    const dirs = readdirSync(`${root}${MIGRATIONS}`).filter((d) => /^\d{14}_/.test(d)).sort();
    expect(dirs.at(-1)).toBe(D120);
  });

  it("is one transaction that sets its lock timeout first and commits last", () => {
    expect(statements[0]).toBe("BEGIN");
    expect(statements[1]).toBe("SET LOCAL lock_timeout = '5s'");
    expect(statements.at(-1)).toBe("COMMIT");
  });

  it("only creates: two tables and their indexes first, then their foreign keys", () => {
    const shape = statements.slice(2, -1).map((s) => s.split(" ").slice(0, 3).join(" "));
    expect(shape).toEqual([
      'CREATE TABLE "CourseCompCard"',
      'CREATE TABLE "CompCardAnswer"',
      "CREATE INDEX \"CompCardAnswer_courseId_sectionId_idx\"",
      "CREATE UNIQUE INDEX",
      'ALTER TABLE "CourseCompCard"',
      'ALTER TABLE "CompCardAnswer"',
      'ALTER TABLE "CompCardAnswer"',
    ]);
    for (const s of statements) expect(s).not.toMatch(/^(DROP|UPDATE|DELETE|INSERT|TRUNCATE|ALTER TABLE "(?!CourseCompCard"|CompCardAnswer"))/);
  });

  it("deletes the sections with their course, and an answer with its card or its course", () => {
    const keys = statements.filter((s) => s.includes("FOREIGN KEY"));
    expect(keys).toHaveLength(3);
    for (const k of keys) expect(k).toContain("ON DELETE CASCADE");
    expect(keys.some((k) => k.includes('REFERENCES "CompCard"("id")'))).toBe(true);
  });

  it("matches the schema: one sections row per course, one answer per card, course, section and question", () => {
    expect(block("CourseCompCard")).toMatch(/courseId\s+String\s+@id/);
    expect(block("CompCardAnswer")).toContain("@@unique([compCardId, courseId, sectionId, questionId])");
    expect(block("CompCardAnswer")).not.toMatch(/\buserId\b/);
    expect(block("Course")).toMatch(/compCardSections CourseCompCard\?/);
  });
});
