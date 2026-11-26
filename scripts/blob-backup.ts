/**
 * A copy of every file in the Blob store (lesson videos, captions, posters,
 * documents) on this computer, with a manifest to check it by. Read-only: it
 * lists the store and downloads each file; it never uploads, moves or deletes
 * anything.
 *
 * Without the token (Vercel won't show a sensitive one), from the database:
 * every address of our store that a lesson's video (source, poster, captions),
 * a lesson document, a course, a project or the deletion queue holds, read in
 * a read-only transaction; the store is public, so the files download without
 * a token. A file nothing names any more isn't listed.
 *
 *   read -rs DATABASE_URL && export DATABASE_URL
 *   npx tsx scripts/blob-backup.ts ~/SEQ-Elevate-backups/files-<date> --from-database
 *   unset DATABASE_URL
 *
 * Or from a list the Vercel CLI wrote (it needs the store connected to the
 * Development environment, which this project doesn't do):
 *
 *   npx vercel@67.0.0 blob list --json --limit 1000 > ~/SEQ-Elevate-backups/blob-list.json
 *   npx tsx scripts/blob-backup.ts ~/SEQ-Elevate-backups/files-<date> --from-list ~/SEQ-Elevate-backups/blob-list.json
 *
 * With the token: the script lists the store itself.
 *
 *   read -rs BLOB_READ_WRITE_TOKEN && export BLOB_READ_WRITE_TOKEN
 *   npx tsx scripts/blob-backup.ts ~/SEQ-Elevate-backups/files-<date>
 *   unset BLOB_READ_WRITE_TOKEN
 *
 * The token is the store's own (Vercel → Storage → the Blob store); it is read
 * from the environment and never printed. The value alone or the whole copied
 * line (BLOB_READ_WRITE_TOKEN="…") both do. The folder must be outside the
 * repository, which is public. Files go to <folder>/files/<pathname>;
 * <folder>/manifest.json lists each file's pathname, size, upload time, etag
 * and SHA-256. Run it again into the same folder to finish an interrupted
 * copy: a file already there with the listed size is checked, not fetched.
 *
 * Prints counts and sizes only; the pathnames of files it couldn't copy go to
 * <folder>/failed.txt. Exit code 0 when every file is copied and matches its
 * listed size, 1 when one isn't (or the list was cut short), 2 when it
 * couldn't run.
 */

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import { BlobAccessError, get, list } from "@vercel/blob";
import { Client } from "pg";

const TAG = "[blob-backup]";
const ATTEMPTS = 3;
/** A file's size before it is downloaded, when nothing has said it. */
const UNKNOWN = -1;
/** The tables that can name a course file; none of them holds a learner's data. */
const FILE_TABLES = ["Lesson", "LessonDocument", "Course", "Project", "PendingFileDeletion"] as const;
const STORE_URL = /https:\/\/[a-z0-9-]+\.public\.blob\.vercel-storage\.com\/[^\s"'\\<>)]+/gi;

type Listed = { url: string; downloadUrl: string; pathname: string; size: number; uploadedAt: string; etag: string };
type Copied = { pathname: string; size: number; uploadedAt: string; etag: string; sha256: string };
type Listing = { blobs: Listed[]; cutShort: boolean };

class Refused extends Error {}

/**
 * The token as pasted. A line copied from Vercel's .env snippet carries the
 * name and quotes around the value (BLOB_READ_WRITE_TOKEN="vercel_blob_rw_…");
 * the store refuses those as a wrong token, so they are taken off.
 */
function tokenOf(raw: string | undefined): string | undefined {
  const token = (raw ?? "")
    .trim()
    .replace(/^(export\s+)?BLOB_READ_WRITE_TOKEN\s*=\s*/, "")
    .replace(/^(["'])(.*)\1$/, "$2")
    .trim();
  return token || undefined;
}

function repositoryRoot(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

/** Where a pathname is written, or null for one that would leave the folder. */
function targetOf(filesDir: string, pathname: string): string | null {
  if (!pathname || isAbsolute(pathname) || pathname.split("/").some((p) => p === ".." || p === "")) return null;
  const target = resolve(filesDir, pathname);
  return target.startsWith(filesDir + sep) ? target : null;
}

async function sha256Of(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

function listedOf(raw: Record<string, unknown>): Listed | null {
  const url = typeof raw.url === "string" ? raw.url : typeof raw.downloadUrl === "string" ? raw.downloadUrl : null;
  if (!url || typeof raw.size !== "number") return null;
  let pathname = typeof raw.pathname === "string" ? raw.pathname : null;
  if (!pathname) {
    try {
      pathname = decodeURIComponent(new URL(url).pathname.slice(1));
    } catch {
      return null;
    }
  }
  return {
    url,
    downloadUrl: typeof raw.downloadUrl === "string" ? raw.downloadUrl : url,
    pathname,
    size: raw.size,
    uploadedAt: raw.uploadedAt ? new Date(raw.uploadedAt as string).toISOString() : "",
    etag: typeof raw.etag === "string" ? raw.etag : "",
  };
}

/** The list the Vercel CLI wrote: its JSON, wherever it starts in the file. */
function listingFromFile(path: string): Listing {
  const text = readFileSync(path, "utf8");
  const start = text.search(/[[{]/);
  if (start < 0) throw new Refused("The list holds no JSON: run the vercel blob list line again, with --json.");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch {
    throw new Refused("The list isn't readable JSON: run the vercel blob list line again, with --json.");
  }
  const page = Array.isArray(parsed) ? { blobs: parsed } : (parsed as { blobs?: unknown; hasMore?: unknown });
  if (!Array.isArray(page.blobs)) throw new Refused("The list names no files: run the vercel blob list line again, with --json.");
  const blobs = page.blobs.map((b) => (b && typeof b === "object" ? listedOf(b as Record<string, unknown>) : null));
  if (blobs.some((b) => !b)) throw new Refused("Some entries of the list name no address or size: run the vercel blob list line again.");
  return { blobs: blobs as Listed[], cutShort: "hasMore" in page && page.hasMore === true };
}

/** A Content-Length header's size, or UNKNOWN. */
function lengthOf(headers: Headers): number {
  const length = Number(headers.get("content-length") ?? NaN);
  return Number.isInteger(length) && length >= 0 ? length : UNKNOWN;
}

/** The size the store answers for a file ahead of downloading it, or UNKNOWN. */
async function sizeOf(url: string): Promise<number> {
  try {
    const res = await fetch(url, { method: "HEAD" });
    return res.ok ? lengthOf(res.headers) : UNKNOWN;
  } catch {
    return UNKNOWN;
  }
}

async function listingFromDatabase(connectionString: string): Promise<Listing> {
  const client = new Client({ connectionString });
  const found = new Map<string, string>();
  try {
    await client.connect();
  } catch {
    throw new Refused("The database couldn't be reached with DATABASE_URL: copy the connection string again — nothing copied.");
  }
  try {
    await client.query("BEGIN TRANSACTION READ ONLY");
    const { rows: present } = await client.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)",
      [FILE_TABLES]
    );
    for (const { name } of present) {
      const { rows } = await client.query<{ j: string }>(`SELECT row_to_json(t)::text AS j FROM "${name}" t`);
      for (const { j } of rows) {
        for (const match of j.matchAll(STORE_URL)) {
          // One file per address: the query and fragment don't name another.
          const url = new URL(match[0]);
          const file = `${url.origin}${url.pathname}`;
          if (!found.has(file)) found.set(file, match[0]);
        }
      }
    }
    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
  const blobs: Listed[] = [];
  for (const file of found.keys()) {
    const pathname = decodeURIComponent(new URL(file).pathname.slice(1));
    blobs.push({ url: file, downloadUrl: file, pathname, size: await sizeOf(file), uploadedAt: "", etag: "" });
  }
  return { blobs, cutShort: false };
}

async function listingFromStore(token: string): Promise<Listing> {
  // Never the token itself: only whether it has a Blob token's shape.
  const unshaped =
    "It doesn't have the shape of a Blob token (it begins vercel_blob_rw_): reveal it before copying, and copy the whole value.";
  if (!/^[\x21-\x7e]+$/.test(token)) {
    // Dots or other characters a hidden value is shown with.
    throw new Refused(`The token holds characters no token has — nothing copied. ${unshaped}`);
  }
  const blobs: Listed[] = [];
  let cursor: string | undefined;
  try {
    do {
      const page = await list({ token, cursor, limit: 1000 });
      for (const b of page.blobs) blobs.push({ ...b, uploadedAt: new Date(b.uploadedAt).toISOString() });
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
  } catch (e) {
    if (e instanceof BlobAccessError) {
      throw new Refused(
        "The store refused the token — nothing copied. " +
          (/^vercel_blob_rw_\w+$/.test(token)
            ? "It has the shape of a Blob token, so it may belong to another store or have been replaced: copy it again from the store seq-elevate-demo-blob."
            : unshaped)
      );
    }
    throw e;
  }
  return { blobs, cutShort: false };
}

/** The file's bytes, with the size the download announces (or UNKNOWN). */
async function bodyOf(blob: Listed, token: string | undefined): Promise<{ body: ReadableStream<Uint8Array>; length: number }> {
  const res = await fetch(blob.downloadUrl);
  if (res.ok && res.body) return { body: res.body, length: lengthOf(res.headers) };
  if (token && (res.status === 401 || res.status === 403 || res.status === 404)) {
    // A private file: the store's token reads it.
    const got = await get(blob.url, { access: "private", token });
    if (got?.stream) return { body: got.stream, length: UNKNOWN };
  }
  throw new Error(`download answered ${res.status}`);
}

/** Copies one file; answers its size and SHA-256. */
async function copyOne(blob: Listed, target: string, token: string | undefined): Promise<{ size: number; sha256: string }> {
  if (blob.size !== UNKNOWN && existsSync(target) && statSync(target).size === blob.size) {
    return { size: blob.size, sha256: await sha256Of(target) };
  }
  mkdirSync(dirname(target), { recursive: true });
  let last: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      const { body, length } = await bodyOf(blob, token);
      await pipeline(Readable.fromWeb(body as import("node:stream/web").ReadableStream), createWriteStream(target));
      const size = statSync(target).size;
      // The listed size, else the one the download announced.
      const expected = blob.size !== UNKNOWN ? blob.size : length;
      if (expected !== UNKNOWN && size !== expected) throw new Error(`size ${size}, expected ${expected}`);
      return { size, sha256: await sha256Of(target) };
    } catch (e) {
      last = e;
    }
  }
  // A partial copy isn't kept: the folder holds only files that match.
  rmSync(target, { force: true });
  throw last;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const fromAt = args.indexOf("--from-list");
  const fromList = fromAt >= 0 ? args[fromAt + 1] : undefined;
  if (fromAt >= 0 && !fromList) {
    console.error(`${TAG} --from-list needs the list file the vercel blob list line wrote — nothing copied.`);
    return 2;
  }
  const fromDatabase = args.includes("--from-database");
  const folderArg = args.filter((a, i) => a !== "--from-database" && (fromAt < 0 || (i !== fromAt && i !== fromAt + 1)))[0];
  const databaseUrl = process.env.DATABASE_URL?.trim().replace(/^(["'])(.*)\1$/, "$2");
  const token = fromList || fromDatabase ? undefined : tokenOf(process.env.BLOB_READ_WRITE_TOKEN);
  if (fromList && fromDatabase) {
    console.error(`${TAG} Use --from-list or --from-database, not both — nothing copied.`);
    return 2;
  }
  if (fromDatabase && !databaseUrl) {
    console.error(`${TAG} --from-database needs DATABASE_URL — nothing copied.`);
    return 2;
  }
  if (!fromList && !fromDatabase && !token) {
    console.error(`${TAG} Neither --from-database, a list (--from-list) nor BLOB_READ_WRITE_TOKEN — nothing copied.`);
    return 2;
  }
  if (!folderArg) {
    console.error(`${TAG} Name the folder to copy into, e.g. ~/SEQ-Elevate-backups/files-20261126 — nothing copied.`);
    return 2;
  }
  const folder = resolve(folderArg);
  const repo = repositoryRoot();
  if (repo && !relative(resolve(repo), folder).startsWith("..")) {
    console.error(`${TAG} The folder is inside the repository, which is public. Choose one outside it — nothing copied.`);
    return 2;
  }

  let listing: Listing;
  try {
    listing = fromDatabase
      ? await listingFromDatabase(databaseUrl!)
      : fromList
        ? listingFromFile(resolve(fromList))
        : await listingFromStore(token!);
  } catch (e) {
    if (e instanceof Refused) {
      console.error(`${TAG} ${e.message}`);
      return 2;
    }
    throw e;
  }
  const { blobs } = listing;
  const filesDir = join(folder, "files");
  mkdirSync(filesDir, { recursive: true });
  const total = blobs.length;
  const listedBytes = blobs.reduce((n, b) => n + Math.max(b.size, 0), 0);
  const unsized = blobs.filter((b) => b.size === UNKNOWN).length;
  console.log(
    `${TAG} ${total} files listed, ${(listedBytes / 1e6).toFixed(1)} MB` +
      (unsized ? ` (and ${unsized} whose size the store gives only as they download).` : ".")
  );

  const copied: Copied[] = [];
  const failed: string[] = [];
  for (const [i, blob] of blobs.entries()) {
    const target = targetOf(filesDir, blob.pathname);
    if (!target) {
      failed.push(`${blob.pathname}\t(not a plain path)`);
      continue;
    }
    try {
      const { size, sha256 } = await copyOne(blob, target, token);
      copied.push({ pathname: blob.pathname, size, uploadedAt: blob.uploadedAt, etag: blob.etag, sha256 });
    } catch (e) {
      failed.push(`${blob.pathname}\t${e instanceof Error ? e.message : String(e)}`);
    }
    if ((i + 1) % 25 === 0) console.log(`${TAG} ${i + 1} of ${total} done.`);
  }

  const copiedBytes = copied.reduce((n, c) => n + c.size, 0);
  writeFileSync(
    join(folder, "manifest.json"),
    JSON.stringify(
      { madeAt: new Date().toISOString(), listed: total, listedBytes, copied: copied.length, copiedBytes, files: copied },
      null,
      2
    )
  );
  writeFileSync(join(folder, "failed.txt"), failed.join("\n") + (failed.length ? "\n" : ""));
  console.log(`${TAG} ${copied.length} of ${total} files copied and checked, ${(copiedBytes / 1e6).toFixed(1)} MB.`);
  if (failed.length) {
    console.log(`${TAG} ${failed.length} not copied: see failed.txt in the folder. Run again to retry them.`);
    return 1;
  }
  if (listing.cutShort) {
    console.log(`${TAG} The list says the store holds more than these files: the rest are not copied.`);
    return 1;
  }
  console.log(`${TAG} Every file is copied. Manifest: manifest.json in the folder.`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`${TAG} Couldn't run: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
);
