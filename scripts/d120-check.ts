/**
 * D120 rehearsal and post-deploy check. Counts and fingerprints only: it
 * never prints a title, an answer, an address or any other content or
 * personal data.
 *
 * On the rehearsal branch, around migrate-deploy.mjs:
 *
 *   DATABASE_URL=<the branch> npx tsx scripts/d120-check.ts --before <file outside the repository>
 *   DATABASE_URL=<the branch> node prisma/migrate-deploy.mjs
 *   DATABASE_URL=<the branch> npx tsx scripts/d120-check.ts --after <the same file>
 *
 * --before writes, for every table that exists now, its row count and a
 * fingerprint of all its rows (an MD5 of the rows as text, in a fixed
 * order) to the file. --after works them out again and fails on any table
 * whose count or fingerprint changed: the migration only adds. Both modes,
 * and the plain run (no argument, e.g. on production right after the
 * deploy), also check, and fail on:
 *   - the migration is recorded as applied (not with --before);
 *   - the tables CourseCompCard and CompCardAnswer exist (not with --before),
 *     with their foreign keys deleting in cascade and the one-answer-per-
 *     question unique index;
 * and print, without judging, how many courses have sections and how many
 * answers there are.
 *
 * Exit code 0 when every check holds, 1 when one fails, 2 when it couldn't
 * run. The file holds counts and hashes only; keep it outside the
 * repository anyway.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const MIGRATION = "20261201090000_d120_comp_card_sections";
const NEW_TABLES = ["CourseCompCard", "CompCardAnswer"];
const TAG = "[d120-check]";
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

type Prints = Record<string, { n: number; h: string }>;

/** Every table but the migrations' own record and D120's two: its count and fingerprint. */
async function fingerprints(prisma: PrismaClient): Promise<Prints> {
  const tables = await prisma.$queryRaw<{ name: string }[]>`
    SELECT table_name AS name FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
    ORDER BY table_name`;
  const out: Prints = {};
  for (const { name } of tables) {
    if (name === "_prisma_migrations" || NEW_TABLES.includes(name)) continue;
    if (!IDENT.test(name)) throw new Error(`unexpected table name shape: ${JSON.stringify(name)}`);
    const [row] = await prisma.$queryRawUnsafe<{ n: number; h: string }[]>(
      `SELECT count(*)::int AS n, md5(coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '')) AS h FROM "${name}" t`
    );
    out[name] = row;
  }
  return out;
}

/** Where the fingerprints go: a path outside the repository. */
function fileArg(arg: string | undefined): string | null {
  if (!arg) return null;
  const path = resolve(arg);
  const repo = resolve(__dirname, "..");
  const rel = relative(repo, path);
  if (!rel.startsWith("..") && !isAbsolute(rel)) return null;
  return path;
}

async function main(): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error(`${TAG} DATABASE_URL is not set — nothing checked.`);
    return 2;
  }
  const [mode, arg] = process.argv.slice(2);
  if (mode !== undefined && mode !== "--before" && mode !== "--after") {
    console.error(`${TAG} usage: d120-check.ts [--before <file> | --after <file>]`);
    return 2;
  }
  const file = mode ? fileArg(arg) : null;
  if (mode && !file) {
    console.error(`${TAG} give a file outside the repository, e.g. ~/SEQ-Elevate-backups/d120-before.json`);
    return 2;
  }
  if (mode === "--after" && !existsSync(file!)) {
    console.error(`${TAG} ${file} doesn't exist: run --before first.`);
    return 2;
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  const failures: string[] = [];
  const check = (ok: boolean, line: string) => {
    console.log(`${TAG} ${ok ? "ok  " : "FAIL"} ${line}`);
    if (!ok) failures.push(line);
  };
  const info = (line: string) => console.log(`${TAG}      ${line}`);
  try {
    const prints = await fingerprints(prisma);
    info(`${Object.keys(prints).length} existing tables fingerprinted, ${Object.values(prints).reduce((a, p) => a + p.n, 0)} rows`);

    if (mode === "--before") {
      writeFileSync(file!, JSON.stringify({ madeAt: new Date().toISOString(), tables: prints }, null, 2));
      info(`written to ${file}`);
      return 0;
    }
    if (mode === "--after") {
      const before = (JSON.parse(readFileSync(file!, "utf8")) as { tables: Prints }).tables;
      const names = [...new Set([...Object.keys(before), ...Object.keys(prints)])].sort();
      let same = 0;
      for (const name of names) {
        const a = before[name];
        const b = prints[name];
        if (a && b && a.n === b.n && a.h === b.h) same++;
        else check(false, `table ${name}: ${a ? `${a.n} rows` : "absent"} before, ${b ? `${b.n} rows` : "absent"} after${a && b && a.n === b.n ? " (same count, rows changed)" : ""}`);
      }
      check(same === names.length, `every existing table unchanged (${same} of ${names.length})`);
    }

    const [applied] = await prisma.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM "_prisma_migrations"
      WHERE migration_name = ${MIGRATION} AND finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    check(applied.n === 1, `migration ${MIGRATION} recorded as applied`);

    const [t] = await prisma.$queryRaw<{ sections: string | null; answers: string | null }[]>`
      SELECT to_regclass('"CourseCompCard"')::text AS sections, to_regclass('"CompCardAnswer"')::text AS answers`;
    check(t.sections !== null, "table CourseCompCard exists");
    check(t.answers !== null, "table CompCardAnswer exists");
    if (t.sections !== null && t.answers !== null) {
      const keys = await prisma.$queryRaw<{ name: string; cascade: boolean }[]>`
        SELECT conname AS name, confdeltype = 'c' AS cascade FROM pg_constraint
        WHERE contype = 'f' AND conrelid IN ('"CourseCompCard"'::regclass, '"CompCardAnswer"'::regclass)
        ORDER BY conname`;
      check(
        keys.length === 3 && keys.every((k) => k.cascade),
        `three foreign keys, each deleting in cascade (${keys.map((k) => k.name).join(", ")})`
      );
      const [unique] = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_indexes
        WHERE tablename = 'CompCardAnswer' AND indexname = 'CompCardAnswer_compCardId_courseId_sectionId_questionId_key'`;
      check(unique.n === 1, "one answer per card, course, section and question (unique index)");
      const [counts] = await prisma.$queryRaw<{ courses: number; answers: number }[]>`
        SELECT (SELECT count(*)::int FROM "CourseCompCard") AS courses, (SELECT count(*)::int FROM "CompCardAnswer") AS answers`;
      info(`courses with Comp Card sections: ${counts.courses}; answers: ${counts.answers}`);
    }
  } catch (error) {
    console.error(`${TAG} couldn't run: ${(error as Error).message.split("\n")[0]}`);
    return 2;
  } finally {
    await prisma.$disconnect();
  }
  console.log(failures.length ? `${TAG} ${failures.length} check(s) failed.` : `${TAG} every check holds.`);
  return failures.length ? 1 : 0;
}

main().then((code) => process.exit(code));
