import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright E2E + accessibility (axe) config.
 *
 * Runs against a local Next dev server (the demo flows are client-state
 * driven and need no database). Run: `pnpm test:e2e`
 * (after `npx playwright install chromium`).
 *
 * Port: defaults to 3000, override with E2E_PORT. `reuseExistingServer` will
 * happily attach to whatever already holds the port — if another project's
 * dev server is on 3000, run `E2E_PORT=3100 pnpm test:e2e` instead of killing it.
 *
 * A second server runs past the 1 December cut-off (D67): the same build
 * and database with RESTRUCTURE_CLOSED_FROM in the past, on its own port
 * (E2E_CUTOFF_PORT, else E2E_PORT + 10). Only the `cutoff` project
 * (r2-cutoff.spec.ts) uses it; every other spec runs before the cut-off.
 *
 * A third server runs with Release 3's settings as production starts with
 * them (spec 15, 17.2): R3_PARTNER_ACCESS and STATS_FROM unset, demo
 * sign-in off (D98), and with the profile gate's kill switch on
 * (R3_PROFILE_GATE=off), on its own port
 * (E2E_SWITCHES_PORT, else E2E_PORT + 20). Only the `switches` project
 * (r3-switches.spec.ts, and r3-profile-gate-off.spec.ts: the profile gate
 * switched off) uses it.
 *
 * The `last` project (r3-data-last.spec.ts: a test account's reset with a
 * deploy's badge backfill, and the clean-up run) acts on the whole
 * database: the run erases every marked test account and ends every demo
 * session, whoever made them. It runs on the main server after every other
 * project has finished (dependencies), so no other spec loses its people.
 * So does r3-integration-last.spec.ts (the partner story, I-E2): it sets
 * the project's country mapping, which every other spec's sign-ups read.
 *
 * Only *.spec.ts files are specs: e2e/fixtures also holds unit tests
 * (*.test.ts) that vitest runs.
 */
const PORT = process.env.E2E_PORT ?? "3000";
const BASE_URL = `http://localhost:${PORT}`;
const CUTOFF_PORT = process.env.E2E_CUTOFF_PORT ?? String(Number(PORT) + 10);
const CUTOFF_URL = `http://localhost:${CUTOFF_PORT}`;
const CUTOFF_SPEC = /r2-cutoff\.spec\.ts$/;
const SWITCHES_PORT = process.env.E2E_SWITCHES_PORT ?? String(Number(PORT) + 20);
const SWITCHES_URL = `http://localhost:${SWITCHES_PORT}`;
const SWITCHES_SPEC = /r3-(switches|profile-gate-off)\.spec\.ts$/;
const LAST_SPEC = /r3-(data|integration)-last\.spec\.ts$/;

// Demo sign-in is opt-in (D98): DEMO_LOGIN_ENABLED and an access code of at
// least 12 characters, so the demo-access E2E can sign in.
// ADMIN_EMAILS lists the one address the workspace-hub spec uses to prove
// the self-healing admin bootstrap (D26); it elevates no one else.
// RESEND_API_KEY is forced to the placeholder so tests can NEVER send real
// email (sign-in links / invitations are logged instead) — even when a
// developer's .env.local holds the real key.
// Release 3 (spec 17.2): organisation-scoped staff see their organisation
// (R3_PARTNER_ACCESS), and statistics count from 2020 (STATS_FROM), so the
// specs see what partner staff will see once the switch is on.
// The site's hourly cap on sign-in emails (D116) is raised, so several runs
// against one database within the same hour don't reach it (the cap itself
// is unit-tested; signin-email.spec.ts tests the per-client limit, at its
// default).
// The specs run before D67's cut-off whatever the day: its default, 1
// December 2026, has passed. The cut-off server sets its own.
const SERVER_ENV = {
  ...process.env,
  DEMO_LOGIN_ENABLED: "true",
  DEMO_ACCESS_CODE: "elevate-demo",
  ADMIN_EMAILS: "e2e-bootstrap-admin@example.com",
  RESEND_API_KEY: "re_placeholder",
  R3_PARTNER_ACCESS: "on",
  STATS_FROM: "2020-01-01T00:00:00Z",
  SIGNIN_EMAILS_PER_HOUR: "10000",
  RESTRUCTURE_CLOSED_FROM: "2099-01-01T00:00:00Z",
};
// The switches server: neither of the two settings above (blank reads as
// unset; Playwright puts this shell's environment under a server's), the
// profile gate off, and demo sign-in off, as on production (D98; SS6 in
// r3-switches.spec.ts).
const SWITCHES_ENV = {
  ...SERVER_ENV,
  R3_PARTNER_ACCESS: "",
  STATS_FROM: "",
  R3_PROFILE_GATE: "off",
  RESTRUCTURE_CLOSED_FROM: "",
  DEMO_LOGIN_ENABLED: "",
  DEMO_ACCESS_CODE: "",
};

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // The DB-backed tests mutate a shared database; keep worker contention low
  // so they don't race each other or starve the single dev server.
  workers: process.env.CI ? 2 : 3,
  reporter: "list",
  expect: { timeout: 10_000 },
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] }, testIgnore: [CUTOFF_SPEC, SWITCHES_SPEC, LAST_SPEC] },
    { name: "cutoff", use: { ...devices["Desktop Chrome"], baseURL: CUTOFF_URL }, testMatch: CUTOFF_SPEC },
    { name: "switches", use: { ...devices["Desktop Chrome"], baseURL: SWITCHES_URL }, testMatch: SWITCHES_SPEC },
    {
      name: "last",
      use: { ...devices["Desktop Chrome"] },
      testMatch: LAST_SPEC,
      dependencies: ["chromium", "cutoff", "switches"],
    },
  ],
  webServer: [
    {
      // Production server starts instantly (no per-request compilation).
      // Build first: `pnpm build`. CI builds before the e2e step.
      command: `pnpm start --port ${PORT}`,
      env: SERVER_ENV,
      url: `${BASE_URL}/en`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: `pnpm start --port ${CUTOFF_PORT}`,
      env: { ...SERVER_ENV, RESTRUCTURE_CLOSED_FROM: "2020-01-01T00:00:00Z" },
      url: `${CUTOFF_URL}/en`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
    {
      command: `pnpm start --port ${SWITCHES_PORT}`,
      env: SWITCHES_ENV,
      url: `${SWITCHES_URL}/en`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
    },
  ],
});
