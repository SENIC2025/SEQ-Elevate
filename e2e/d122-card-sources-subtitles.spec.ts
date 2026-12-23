import { test, expect, type Locator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { StoredPart } from "@/lib/cms/sections/contract";
import { createPerson } from "./fixtures/people";
import { narrative, ownLessonId, partId, removeLearners, removeR2Course, runId, seedR2Course, signIn } from "./fixtures/r2-course";

/**
 * D122: a partner's two questions about a course they built. The course is
 * shaped as theirs: a lesson of its own with a video, then the standard
 * reflection lesson holding a self-assessment and a titled reflection.
 *
 *   S1  the Comp Card panel names the lesson and the questions each
 *       ready-made section draws from, before it is added and after, and
 *       says when there is nothing yet; a question that is only a draft
 *       isn't counted. The number is the one learners see: the reflection
 *       is lesson 5, after the standard text lessons the course keeps;
 *   S2  a question added to a lesson shows in the panel once the page has
 *       read the course again, without opening it afresh;
 *   S3  the editor adds German and Greek subtitles to a video that has
 *       English ones: all three are stored; one removed leaves the others;
 *   S4  a learner's subtitles start in the language of their pages, also
 *       where the course isn't switched on in it yet, and the others are
 *       offered; English pages start in English;
 *   S5  two languages' files are uploaded at once: each row stands on its
 *       own, the save waits for the slower one, and both are stored;
 *   S6  at 320 px the page doesn't scroll sideways in any language, with
 *       the typeface or a wider one in its place.
 *
 * Requires a real database: gated on E2E_DB=1.
 */

const DB = process.env.E2E_DB === "1";
const prisma = DB
  ? new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })
  : (null as unknown as PrismaClient);
const describe = DB ? test.describe : test.describe.skip;
test.describe.configure({ mode: "serial" });

const RUN = runId();
const SLUG = `e2e-d122-${RUN}`;
const OWN = ownLessonId();
const EMAILS = { editor: `e2e-d122-editor-${RUN}@example.com`, learner: `e2e-d122-learner-${RUN}@example.com` };
/** As long as a lesson's name can nearly be (40 characters): the panel names it on a phone too. */
const LONG_NAME = "Reflection on what you have learned";
const STATEMENTS = ["I can spot a claim without evidence.", "I ask who says so before I share."];
const PROMPTS = ["What went well?", "What will you do differently?"];
/** A Vercel Blob store, ours on this server (r3-media.spec.ts); answered here. */
const VTT = (lang: string) => `https://e2e-store.public.blob.vercel-storage.com/${RUN}.${lang}.vtt`;
const LANGUAGES = ["en", "de", "el"];

const rating = {
  id: partId(),
  type: "rating",
  data: {
    kind: "rating",
    title: { en: "Self Assessment" },
    minLabel: { en: "Strongly disagree" },
    maxLabel: { en: "Strongly agree" },
    statements: STATEMENTS.map((text, i) => ({ id: `s${i + 1}`, text: { en: text } })),
  },
  draft: null,
} as unknown as StoredPart;
const reflection = {
  id: partId(),
  type: "reflection",
  data: { kind: "reflection", title: { en: "Looking back" }, prompts: PROMPTS.map((label, i) => ({ id: `r${i + 1}`, label: { en: label } })) },
  draft: null,
} as unknown as StoredPart;
const quiz = {
  kind: "assessment",
  title: { en: "Check the claim" },
  intro: { en: "Pick one." },
  questions: [
    {
      id: "q1",
      question: { en: "Which claim has evidence?" },
      options: [
        { id: "a", text: { en: "The one with a source" } },
        { id: "b", text: { en: "The loud one" } },
      ],
      correctOptionId: "a",
    },
  ],
};
const quizPart = (saved: boolean) => ({ id: partId(), type: "quiz", data: saved ? quiz : null, draft: saved ? null : quiz });

async function noSeriousViolations(page: Page, what: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, `${what}: ${JSON.stringify(serious.map((v) => v.id))}`).toEqual([]);
}

/** Subtitle files as our store serves them: readable by the player. */
const serveSubtitles = (page: Page) =>
  page.route("https://e2e-store.public.blob.vercel-storage.com/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "text/vtt",
      headers: { "access-control-allow-origin": "*" },
      body: "WEBVTT\n\n00:00.000 --> 00:05.000\nE2E subtitle\n",
    })
  );

/** The languages the browser is showing, and every one it offers. */
const subtitlesOf = (video: Locator) =>
  video.evaluate((v: HTMLVideoElement) => ({
    showing: [...v.textTracks].filter((t) => t.mode === "showing").map((t) => t.language),
    offered: [...v.textTracks].map((t) => `${t.language}:${t.label}`),
  }));

describe("D122: where a Comp Card section comes from, and subtitles per language", () => {
  const people: Record<keyof typeof EMAILS, { userId: string; sessionToken: string }> = {} as never;
  const setOwnParts = (part: unknown) =>
    prisma.lesson.updateMany({
      where: { courseSlug: SLUG, stageKey: OWN },
      data: { parts: { v: 1, items: [{ id: "main", type: "main" }, part] } as never },
    });
  const storedCaptions = async () =>
    ((await prisma.lesson.findFirst({ where: { courseSlug: SLUG, stageKey: OWN }, select: { video: true } }))?.video as {
      captions?: { lang: string; src: string }[];
    } | null)?.captions?.map((c) => [c.lang, c.src]);

  test.beforeAll(async () => {
    await seedR2Course(prisma, {
      slug: SLUG,
      title: { en: `Critical thinking ${RUN}` },
      // German and Greek aren't switched on for the course yet.
      readyLocales: [],
      lessons: [
        {
          id: OWN,
          label: { en: "Spot the claim" },
          narrative: narrative({ en: { title: "Spot the claim", text: "Watch, then decide." } }),
          video: {
            provider: "file",
            src: "/demo/sample-lesson.webm",
            title: "A claim",
            captions: [{ src: VTT("en"), label: "English", lang: "en", default: true }],
            cues: [],
          },
        },
        { id: "reflection", label: { en: LONG_NAME }, narrative: narrative({ en: { title: "Reflection", text: "Look back." } }), parts: [rating, reflection] },
      ],
    });
    await removeLearners(prisma, Object.values(EMAILS));
    people.editor = await createPerson(prisma, { email: EMAILS.editor, roles: ["CONTENT_EDITOR"], organisation: "A" });
    people.learner = await createPerson(prisma, { email: EMAILS.learner, roles: ["LEARNER"] });
  });

  test.afterAll(async () => {
    if (!DB) return;
    await removeLearners(prisma, Object.values(EMAILS));
    await removeR2Course(prisma, SLUG);
  });

  test("S1: the panel names the lessons and questions behind each ready-made section", async ({ page, context }) => {
    await setOwnParts(quizPart(false));
    await signIn(context, people.editor.sessionToken);
    await page.goto(`/en/content/courses/${SLUG}`);
    const panel = page.getByRole("region", { name: "Comp Card", exact: true });
    const choose = panel.getByLabel("Add a section");
    const option = (kind: string) => choose.locator(`option[value=${kind}]`);
    await expect(option("rating")).toHaveText(`Self-assessment (from “5. ${LONG_NAME}”)`, { timeout: 20_000 });
    await expect(option("reflection")).toHaveText(`Reflection (from “5. ${LONG_NAME}”)`);
    // The quick check is only a draft: learners don't get it.
    await expect(option("quiz")).toHaveText("Quick checks (nothing in your lessons yet)");

    await choose.selectOption("quiz");
    await expect(panel.getByText("Nothing to show yet: none of your lessons gives learners questions of this kind.")).toBeVisible();

    await choose.selectOption("rating");
    const source = panel.getByText(`5. ${LONG_NAME}: Self Assessment`);
    await expect(source).toBeVisible();
    await expect(panel.getByText("(2 statements)")).toBeVisible();
    await expect(panel.getByText(STATEMENTS[0])).toBeHidden();
    await source.click();
    for (const s of STATEMENTS) await expect(panel.getByText(s)).toBeVisible();

    // Added, it still says so, on its own.
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    const added = panel.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "1. Self-assessment" }) });
    await expect(added.getByText("Filled in from these lessons:")).toBeVisible();
    await expect(added.getByText(`5. ${LONG_NAME}: Self Assessment`)).toBeVisible();
    await choose.selectOption("reflection");
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    await expect(panel.getByText(`5. ${LONG_NAME}: Looking back`)).toBeVisible();
    await noSeriousViolations(page, "the Comp Card panel with its sections' lessons");
    await panel.screenshot({ path: "test-results/d122-panel.png" });

    // On a phone nothing sticks out of the panel, however long the names.
    await page.setViewportSize({ width: 320, height: 800 });
    const wide = await panel.evaluate((el) => {
      const edge = el.getBoundingClientRect().right;
      return [...el.querySelectorAll("*")].filter((x) => x.getBoundingClientRect().right > edge + 0.5 && !x.closest(".sr-only, option, optgroup")).map((x) => x.tagName);
    });
    await panel.screenshot({ path: "test-results/d122-panel-phone.png" });
    expect(wide, "nothing wider than the panel at 320 px").toEqual([]);
    await page.setViewportSize({ width: 1280, height: 800 });
    await panel.getByRole("button", { name: "Save Comp Card sections" }).click();
    await expect(panel.getByText("Saved. Learners see it now.")).toBeVisible();
  });

  for (const locale of ["en", "de", "el"] as const) {
    test(`S6 (${locale}): on a phone, the course page and its panel fit, also in a wide typeface`, async ({ page, context }) => {
      await page.setViewportSize({ width: 320, height: 800 });
      await signIn(context, people.editor.sessionToken);
      await page.goto(`/${locale}/content/courses/${SLUG}?lesson=${OWN}`);
      // S1 saved two ready-made sections: wait until both are shown.
      await expect(page.getByRole("region", { name: "Comp Card", exact: true }).locator("details")).toHaveCount(2, { timeout: 20_000 });
      // Browsers without the site's font fall back to wider ones.
      await page.addStyleTag({ content: `* { font-family: Verdana, "DejaVu Sans", sans-serif !important; }` });
      const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(sideways, "no sideways scroll").toBeLessThanOrEqual(0);
    });
  }

  test("S2: a question saved in a lesson reaches the open panel", async ({ page, context }) => {
    await signIn(context, people.editor.sessionToken);
    let actions = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"]) actions++;
    });
    await page.goto(`/en/content/courses/${SLUG}`);
    const panel = page.getByRole("region", { name: "Comp Card", exact: true });
    const quizOption = panel.getByLabel("Add a section").locator("option[value=quiz]");
    await expect(quizOption).toHaveText("Quick checks (nothing in your lessons yet)", { timeout: 20_000 });

    // Saved for learners (here by a colleague), then the page reads the
    // course again, as it does after every save.
    await setOwnParts(quizPart(true));
    await page.getByRole("textbox", { name: "Subtitle", exact: true }).fill(`Think twice ${RUN}`);
    await page.getByRole("button", { name: "Save title and subtitle" }).click();
    await expect(quizOption).toHaveText("Quick checks (from “1. Spot the claim”)", { timeout: 20_000 });

    // Reading the questions doesn't itself make the page read again.
    await page.waitForTimeout(1500);
    const settled = actions;
    await page.waitForTimeout(2500);
    expect(actions, "no request loop").toBe(settled);
  });

  test("S3: subtitles in each language, on one video", async ({ page, context }) => {
    await serveSubtitles(page);
    await signIn(context, people.editor.sessionToken);
    await page.goto(`/en/content/courses/${SLUG}?lesson=${OWN}`);
    const lesson = page.locator(`#lesson-${OWN}`).filter({ visible: true });
    const subtitles = lesson.getByRole("group", { name: "Subtitles (WebVTT, one file per language)" });
    await expect(subtitles.getByText("English subtitles attached.")).toBeVisible({ timeout: 20_000 });
    await expect(subtitles.getByText("No German subtitles yet.")).toBeVisible();

    const save = lesson.getByRole("button", { name: "Save video" });
    await subtitles.getByLabel("German subtitle file URL").fill(VTT("de"));
    await subtitles.getByLabel("Greek subtitle file URL").fill(VTT("el"));
    await expect(subtitles.getByText("Greek subtitles attached.")).toBeVisible();
    await noSeriousViolations(page, "the video editor with three subtitle languages");
    await subtitles.screenshot({ path: "test-results/d122-subtitles.png" });
    await save.click();
    await expect(lesson.getByText("Saved — learners see it on this lesson.")).toBeVisible();
    expect(await storedCaptions()).toEqual(LANGUAGES.map((l) => [l, VTT(l)]));

    // Opened again, all three are there; one removed leaves the others.
    await page.reload();
    await expect(subtitles.getByText("German subtitles attached.")).toBeVisible({ timeout: 20_000 });
    await subtitles.getByRole("button", { name: "Remove Greek subtitles" }).click();
    await save.click();
    await expect(lesson.getByText("Saved — learners see it on this lesson.")).toBeVisible();
    expect(await storedCaptions()).toEqual([["en", VTT("en")], ["de", VTT("de")]]);
    await subtitles.getByLabel("Greek subtitle file URL").fill(VTT("el"));
    await expect(lesson.getByText("Saved — learners see it on this lesson.")).toHaveCount(0);
    await save.click();
    await expect(lesson.getByText("Saved — learners see it on this lesson.")).toBeVisible();

    // A YouTube video's subtitles are YouTube's: the files aren't asked for.
    await lesson.getByLabel("Video URL (direct .mp4/.webm or a YouTube link)").fill("https://youtu.be/e2eVideo001");
    await expect(subtitles.getByText("A YouTube video's subtitles come from YouTube.")).toBeVisible();
    await expect(subtitles.getByLabel("German subtitle file URL")).toBeHidden();
  });

  test("S5: two languages' files upload at once, and the save waits for both", async ({ page, context }) => {
    await serveSubtitles(page);
    // The site's upload route and Vercel's store, stood in for: German's
    // file is held back until the test lets it go.
    await page.route("**/api/storage/status", (route) => route.fulfill({ json: { signedIn: true, canUpload: true, storage: "ready" } }));
    await page.route("**/api/caption/upload", (route) =>
      route.fulfill({ json: { type: "blob.generate-client-token", clientToken: "vercel_blob_client_e2estore_e2e" } })
    );
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/^https:\/\/(vercel\.com\/api\/blob|blob\.vercel-storage\.com)/, async (route) => {
      const name = new URL(route.request().url()).searchParams.get("pathname") ?? "";
      const lang = name.includes(".de.") ? "de" : "el";
      if (lang === "de") await held;
      const url = VTT(`up-${lang}`);
      await route.fulfill({
        headers: { "access-control-allow-origin": "*" },
        json: { url, downloadUrl: url, pathname: name, contentType: "text/vtt", contentDisposition: "inline" },
      });
    });
    await signIn(context, people.editor.sessionToken);
    await page.goto(`/en/content/courses/${SLUG}?lesson=${OWN}`);
    const lesson = page.locator(`#lesson-${OWN}`).filter({ visible: true });
    const subtitles = lesson.getByRole("group", { name: "Subtitles (WebVTT, one file per language)" });
    await expect(subtitles.getByText("German subtitles attached.")).toBeVisible({ timeout: 20_000 });
    const save = lesson.getByRole("button", { name: "Save video" });
    const pick = (language: string, code: string) =>
      subtitles.getByLabel(`Upload .vtt (${language} subtitles)`).setInputFiles({
        name: `lesson.${code}.vtt`,
        mimeType: "text/vtt",
        buffer: Buffer.from("WEBVTT\n\n00:00.000 --> 00:05.000\nE2E\n"),
      });

    await pick("German", "de");
    await pick("Greek", "el");
    await expect(subtitles.getByText("Greek subtitles attached.")).toBeVisible();
    await expect(subtitles.getByText("Not saved yet — still uploading.")).toBeVisible();
    await expect(lesson.getByText("Finish uploading the German subtitles (or paste a link to a .vtt file) before saving the video to a lesson.")).toBeVisible();
    await expect(save).toBeDisabled();

    release();
    await expect(subtitles.getByText("German subtitles attached.")).toBeVisible();
    await save.click();
    await expect(lesson.getByText("Saved — learners see it on this lesson.")).toBeVisible();
    expect(await storedCaptions()).toEqual([["en", VTT("en")], ["de", VTT("up-de")], ["el", VTT("up-el")]]);
  });

  for (const [locale, own] of [
    ["en", "en"],
    ["de", "de"],
    ["el", "el"],
  ] as const) {
    test(`S4 (${locale}): the subtitles start in the learner's language`, async ({ page, context }) => {
      await serveSubtitles(page);
      await signIn(context, people.learner.sessionToken);
      await page.goto(`/${locale}/learner/course/${SLUG}`);
      const video = page.getByTestId("lesson-video").filter({ visible: true });
      await expect(video).toHaveCount(1, { timeout: 20_000 });
      await expect
        .poll(() => subtitlesOf(video))
        .toEqual({ showing: [own], offered: ["en:English", "de:Deutsch", "el:Ελληνικά"] });
    });
  }
});
