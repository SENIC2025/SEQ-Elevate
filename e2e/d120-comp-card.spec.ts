import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createWorld, removeWorld, runId, signIn, type World } from "./fixtures/people";
import { callAction } from "./fixtures/server-action";

/**
 * D120: a course's Comp Card sections, chosen on its page; the learner's
 * answers on their Comp Card; what the card's facilitators read.
 *
 *   E1  an editor adds a section of their own (a longer answer and a 1–5
 *       scale) and the ready-made reflection on the world course's page,
 *       and saves: the sections are stored, in order;
 *   E2  a learner of the course answers both on their Comp Card and saves:
 *       one row per answer; the page has no serious axe violation;
 *   E3  the editor can't remove an answered question: the page says so,
 *       and a save without it is refused, naming it; hiding it is saved;
 *   E4  the learner's card, shared under the earlier wording, shows its
 *       facilitator the journal only; after "Share my course sections too"
 *       the facilitator reads the answers; a facilitator of another
 *       organisation reads nothing;
 *   E5  the editor adds the course presentation (D121), which goes first;
 *       the learner's card shows it under the course's title, lists one
 *       per line, before the course's questions; the facilitator gets it
 *       with the answers.
 *
 * The world (e2e/fixtures/people.ts) gives the course, its learners and
 * staff; its course is removed afterwards, and its sections and answers
 * with it. Requires a real database — gated on E2E_DB=1.
 */

const DB = process.env.E2E_DB === "1";
const prisma = DB
  ? new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) })
  : (null as unknown as PrismaClient);

const describe = DB ? test.describe : test.describe.skip;
test.describe.configure({ mode: "serial" });

const RUN = runId();
const CARD_PAGE = "/en/learner/comp-card";
const SECTIONS_FILE = "src/app/actions/course-comp-card.ts";
const FACILITATOR_FILE = "src/app/actions/facilitator.ts";
const TITLE = `Self-check ${RUN}`;
const LONG = "What will you try next week?";
const SCALE = "How confident are you now?";
const ABOUT = `A short course on thinking before deciding ${RUN}.`;

async function noSeriousViolations(page: Page, what: string) {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]).analyze();
  const serious = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(serious, `${what}: ${JSON.stringify(serious.map((v) => v.id))}`).toEqual([]);
}

describe("D120 Comp Card sections", () => {
  let world: World;

  test.beforeAll(async () => {
    world = await createWorld(prisma, { run: RUN });
  });

  test.afterAll(async () => {
    if (world) {
      await prisma.auditLog.deleteMany({ where: { entityId: world.course.slug, action: "course.comp_card_saved" } });
      await removeWorld(prisma, world);
    }
  });

  const stored = async () =>
    (await prisma.courseCompCard.findUnique({ where: { courseId: world.course.id }, select: { content: true } }))?.content as
      | { sections: { id: string; kind: string; hidden?: true; questions?: { id: string; type: string; text: { en?: string }; hidden?: true }[] }[] }
      | undefined;

  test("E1: an editor chooses the course's sections on its page", async ({ page, context }) => {
    await signIn(context, world.people.EA.sessionToken);
    await page.goto(`/en/content/courses/${world.course.slug}`);
    const panel = page.getByRole("region", { name: "Comp Card", exact: true });
    await expect(panel.getByText("No sections yet")).toBeVisible({ timeout: 20_000 });

    await panel.getByLabel("Add a section").selectOption("own");
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    await panel.getByLabel("Section title").fill(TITLE);
    await panel.getByLabel("Question 1", { exact: true }).fill(LONG);
    await panel.getByRole("button", { name: "Add a question" }).click();
    await panel.getByLabel("Question 2", { exact: true }).fill(SCALE);
    await panel.getByLabel("Answer type").nth(1).selectOption("scale");
    await panel.getByLabel("Add a section").selectOption("reflection");
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    await expect(panel.getByText("Unsaved changes")).toBeVisible();

    await panel.getByRole("button", { name: "Save Comp Card sections" }).click();
    await expect(panel.getByText("Saved. Learners see it now.")).toBeVisible();
    const content = await stored();
    expect(content?.sections.map((s) => s.kind)).toEqual(["own", "reflection"]);
    expect(content?.sections[0].questions?.map((q) => [q.type, q.text.en])).toEqual([
      ["long", LONG],
      ["scale", SCALE],
    ]);
    const audit = await prisma.auditLog.findFirst({ where: { entityId: world.course.slug, action: "course.comp_card_saved" } });
    expect(audit?.metadata).toEqual({ sections: 2 });
  });

  test("E2: a learner of the course answers its questions on their Comp Card", async ({ page, context }) => {
    await signIn(context, world.people.LA1.sessionToken);
    await page.goto(CARD_PAGE);
    const courses = page.getByRole("region", { name: "From your courses" });
    await expect(courses.getByRole("heading", { name: `E2E world ${RUN}` })).toBeVisible({ timeout: 20_000 });
    await expect(courses.getByRole("group", { name: TITLE })).toBeVisible();
    // Nothing answered in the course's own reflection: that section isn't shown.
    await expect(courses.getByRole("heading", { name: "Reflection" })).toHaveCount(0);

    await courses.getByLabel(LONG).fill(`Ask for feedback ${RUN}`);
    await courses.getByRole("group", { name: SCALE }).getByRole("button", { name: "4", exact: true }).click();
    await expect(courses.getByText("Unsaved answers")).toBeVisible();
    await courses.getByRole("button", { name: "Save answers" }).click();
    await expect(courses.getByText("Answers saved")).toBeVisible();

    const card = await prisma.compCard.findUniqueOrThrow({
      where: { userId_projectId: { userId: world.people.LA1.userId, projectId: "seq-elevate" } },
      select: { id: true },
    });
    const answers = await prisma.compCardAnswer.findMany({
      where: { compCardId: card.id, courseId: world.course.id },
      select: { text: true, scale: true },
      orderBy: { createdAt: "asc" },
    });
    expect(answers.map((a) => a.scale ?? a.text).sort()).toEqual([4, `Ask for feedback ${RUN}`].sort());
    await noSeriousViolations(page, "the Comp Card with course sections");
  });

  test("E3: an answered question can be hidden, not removed", async ({ page, context, request }) => {
    await signIn(context, world.people.EA.sessionToken);
    await page.goto(`/en/content/courses/${world.course.slug}`);
    const panel = page.getByRole("region", { name: "Comp Card", exact: true });
    await expect(panel.getByRole("heading", { name: `1. ${TITLE}` })).toBeVisible({ timeout: 20_000 });
    await expect(panel.getByRole("button", { name: `Remove: ${LONG}` })).toHaveAttribute("aria-disabled", "true");
    await expect(panel.getByText("Learners have answered this, so it can't be removed.").first()).toBeVisible();

    // A save that leaves it out is refused by the server, whatever the page offers.
    const loaded = await callAction(request, {
      as: world.people.EA,
      page: `/en/content/courses/${world.course.slug}`,
      file: SECTIONS_FILE,
      name: "loadCourseCompCardForEditor",
      args: [world.course.slug],
    });
    const { content, base } = loaded.result as { content: { v: 1; sections: { kind: string; questions?: { text: { en?: string } }[] }[] }; base: string };
    const without = {
      v: 1,
      sections: content.sections.map((s) => (s.kind === "own" ? { ...s, questions: s.questions!.filter((q) => q.text.en !== LONG) } : s)),
    };
    const refused = await callAction(request, {
      as: world.people.EA,
      page: `/en/content/courses/${world.course.slug}`,
      file: SECTIONS_FILE,
      name: "saveCourseCompCard",
      args: [world.course.slug, without, base],
    });
    expect(refused.result).toEqual({ ok: false, error: "answered-removed", names: [LONG] });

    // Hidden on the page and saved: kept, with its answer.
    await panel.getByRole("button", { name: `Hide: ${LONG}` }).click();
    await panel.getByRole("button", { name: "Save Comp Card sections" }).click();
    await expect(panel.getByText("Saved. Learners see it now.")).toBeVisible();
    const content2 = await stored();
    expect(content2?.sections[0].questions?.find((q) => q.text.en === LONG)?.hidden).toBe(true);
    expect(await prisma.compCardAnswer.count({ where: { courseId: world.course.id } })).toBe(2);
  });

  test("E4: the card's facilitator reads its course sections once the learner shares them", async ({ page, context, request }) => {
    const read = (as: World["people"]["FA"]) =>
      callAction(request, {
        as,
        page: "/en/facilitator",
        file: FACILITATOR_FILE,
        name: "loadSharedCourseCards",
        args: [world.people.LA1.userId, "en"],
      });
    // Shared by the world under an earlier wording: the journal only.
    expect((await read(world.people.FA)).result).toBe("journal-only");
    expect((await read(world.people.FB)).result).toBeNull();

    await signIn(context, world.people.LA1.sessionToken);
    await page.goto(CARD_PAGE);
    const again = page.getByRole("button", { name: "Share my course sections too" });
    await expect(again).toBeVisible({ timeout: 20_000 });
    await expect(again).not.toHaveAttribute("aria-disabled", "true", { timeout: 15_000 });
    await again.click();
    await expect(again).toHaveCount(0);

    const shared = (await read(world.people.FA)).result as { cards: { slug: string; sections: { kind: string }[]; answers: Record<string, { scale: number | null }> }[] };
    expect(shared.cards.map((c) => c.slug)).toEqual([world.course.slug]);
    // The hidden question's answer stays stored, and isn't sent at all.
    expect(Object.values(shared.cards[0].answers)).toEqual([{ text: "", scale: 4 }]);
    expect((await read(world.people.FB)).result).toBeNull();
  });

  test("E5: the course presentation opens the course's part of the card", async ({ page, context, request }) => {
    await signIn(context, world.people.EA.sessionToken);
    await page.goto(`/en/content/courses/${world.course.slug}`);
    const panel = page.getByRole("region", { name: "Comp Card", exact: true });
    await expect(panel.getByRole("heading", { name: `1. ${TITLE}` })).toBeVisible({ timeout: 20_000 });
    await panel.getByLabel("Add a section").selectOption("presentation");
    await panel.getByRole("button", { name: "Add", exact: true }).click();
    await expect(panel.getByRole("heading", { name: "1. Course presentation" })).toBeVisible();
    // Offered once: it is no longer in the list.
    await expect(panel.getByLabel("Add a section").locator("option[value=presentation]")).toHaveCount(0);
    await panel.getByLabel("Description", { exact: true }).fill(ABOUT);
    await panel.getByLabel("Competences", { exact: true }).fill("- Critical thinking\n- Asking good questions");
    await panel.getByLabel("Key learning outcomes", { exact: true }).fill("1. Spot a shortcut\n2. Decide with evidence");
    await panel.screenshot({ path: "test-results/d121-presentation-panel.png" });
    await panel.getByRole("button", { name: "Save Comp Card sections" }).click();
    await expect(panel.getByText("Saved. Learners see it now.")).toBeVisible();
    const content = (await stored()) as unknown as { sections: { kind: string; description?: { en?: string }; competences?: { en?: string } }[] };
    expect(content.sections.map((s) => s.kind)).toEqual(["presentation", "own", "reflection"]);
    expect(content.sections[0]).toMatchObject({ description: { en: ABOUT }, competences: { en: "- Critical thinking\n- Asking good questions" } });
    await noSeriousViolations(page, "the Comp Card panel with the course presentation");

    await signIn(context, world.people.LA1.sessionToken);
    await page.goto(CARD_PAGE);
    const courses = page.getByRole("region", { name: "From your courses" });
    await expect(courses.getByRole("heading", { name: "Course presentation" })).toBeVisible({ timeout: 20_000 });
    await expect(courses.getByText(ABOUT)).toBeVisible();
    await expect(courses.getByRole("heading", { name: "Competences" })).toBeVisible();
    await expect(courses.getByRole("listitem").filter({ hasText: /^Critical thinking$/ })).toBeVisible();
    await expect(courses.getByRole("listitem").filter({ hasText: /^Decide with evidence$/ })).toBeVisible();
    const text = (await courses.textContent()) ?? "";
    expect(text.indexOf(`E2E world ${RUN}`)).toBeLessThan(text.indexOf(ABOUT));
    expect(text.indexOf(ABOUT)).toBeLessThan(text.indexOf(TITLE));
    await noSeriousViolations(page, "the Comp Card with the course presentation");
    await page.screenshot({ path: "test-results/d121-presentation-card.png", fullPage: true });

    const shared = await callAction(request, {
      as: world.people.FA,
      page: "/en/facilitator",
      file: FACILITATOR_FILE,
      name: "loadSharedCourseCards",
      args: [world.people.LA1.userId, "en"],
    });
    const cards = (shared.result as { cards: { sections: { kind: string; competences?: string[] }[] }[] }).cards;
    expect(cards[0].sections.map((s) => s.kind)).toEqual(["presentation", "own"]);
    expect(cards[0].sections[0].competences).toEqual(["Critical thinking", "Asking good questions"]);
  });
});
