import { test, expect, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import type { StoredPart } from "@/lib/cms/sections/contract";
import { createPerson } from "./fixtures/people";
import { narrative, ownLessonId, partId, removeLearners, removeR2Course, runId, seedR2Course, signIn } from "./fixtures/r2-course";

/**
 * D120: what a learner answers in a course's reflection lesson reaches the
 * ready-made Reflection and Self-assessment sections of their Comp Card.
 * The course is shaped as partners build theirs: a lesson of its own,
 * then the standard reflection lesson holding a self-assessment (five
 * statements) and a titled reflection (seven questions) of its own; the
 * course's Comp Card panel holds Reflection and Self-assessment.
 *
 *   LA1  a learner answers the lesson in the player; their Comp Card shows
 *        the course, its questions and their answers;
 *   LA2  a staff member (a content editor, as partner staff are) does the
 *        same, as partners test their courses.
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
const SLUG = `e2e-lesson-answers-${RUN}`;
const TITLE = `Lesson answers ${RUN}`;
const OWN = ownLessonId();
const RATING_TITLE = "Self Assessment";
const REFLECTION_TITLE = "What is the most important thing you learned from this course?";
const STATEMENTS = [
  "Before taking this course, I was familiar with the concept of critical thinking.",
  "This course helped me improve my understanding of critical thinking.",
];
const PROMPTS = ["What went well?", "What was hard?", "What is the most important thing you learned from this course?"];
const EMAILS = { learner: `e2e-la-learner-${RUN}@example.com`, staff: `e2e-la-staff-${RUN}@example.com` };

const rating: StoredPart = {
  id: partId() as `p-${string}`,
  type: "rating",
  data: {
    kind: "rating",
    title: { en: RATING_TITLE },
    intro: { en: "Please indicate how much you agree with each statement." },
    minLabel: { en: "Strongly disagree" },
    maxLabel: { en: "Strongly agree" },
    statements: STATEMENTS.map((text, i) => ({ id: `s${i + 1}`, text: { en: text } })),
  },
  draft: null,
} as StoredPart;
const reflection: StoredPart = {
  id: partId() as `p-${string}`,
  type: "reflection",
  data: {
    kind: "reflection",
    title: { en: REFLECTION_TITLE },
    intro: { en: "Answer with your words" },
    prompts: PROMPTS.map((label, i) => ({ id: `r${i + 1}`, label: { en: label } })),
  },
  draft: null,
} as StoredPart;

const counter = (page: Page) => page.getByText(/^\d+ \/ \d+ · /).filter({ visible: true });


describe("D120 lesson answers on the Comp Card", () => {
  const people: Record<"learner" | "staff", { userId: string; sessionToken: string }> = {} as never;

  test.beforeAll(async () => {
    const course = await seedR2Course(prisma, {
      slug: SLUG,
      title: { en: TITLE },
      lessons: [
        { id: OWN, label: { en: "Course presentation" }, narrative: narrative({ en: { title: "Course presentation", text: "What this course is about." } }) },
        {
          id: "reflection",
          narrative: narrative({ en: { title: "Reflection", text: "Take a moment to reflect on what you just practised." } }),
          parts: [rating, reflection],
        },
      ],
    });
    await prisma.courseCompCard.create({
      data: {
        courseId: course.id,
        content: { v: 1, sections: [{ id: "c-reflect1", kind: "reflection" }, { id: "c-selfass1", kind: "rating" }] },
      },
    });
    await removeLearners(prisma, Object.values(EMAILS));
    people.learner = await createPerson(prisma, { email: EMAILS.learner, roles: ["LEARNER"] });
    people.staff = await createPerson(prisma, { email: EMAILS.staff, roles: ["CONTENT_EDITOR"], organisation: "A" });
  });

  test.afterAll(async () => {
    if (!DB) return;
    await removeLearners(prisma, Object.values(EMAILS));
    await removeR2Course(prisma, SLUG);
  });

  for (const who of ["learner", "staff"] as const) {
    test(`${who}: answers in the reflection lesson show on the Comp Card`, async ({ page, context }) => {
      test.setTimeout(120_000);
      await signIn(context, people[who].sessionToken);
      await page.goto(`/en/learner/course/${SLUG}`);
      await expect(counter(page)).toHaveText(/^1 \/ \d+ · Course presentation/, { timeout: 20_000 });
      // On to the reflection lesson, one Continue at a time (retried against the hydration race).
      const next = page.getByRole("main").getByRole("button", { name: /^continue$/i }).filter({ visible: true });
      for (let step = 2; step <= 5; step++) {
        await expect(async () => {
          const at = (await counter(page).textContent())?.trim() ?? "";
          if (at.startsWith(`${step - 1} /`)) await next.click();
          await expect(counter(page)).toHaveText(new RegExp(`^${step} / `), { timeout: 5000 });
        }).toPass({ timeout: 20_000 });
      }
      await expect(counter(page)).toHaveText(/ · Reflection$/);

      const main = page.getByRole("main");
      const ratingRegion = main.getByRole("region", { name: RATING_TITLE, exact: true });
      await ratingRegion.getByRole("group", { name: STATEMENTS[0] }).getByRole("radio", { name: "4 of 5" }).check();
      await ratingRegion.getByRole("group", { name: STATEMENTS[1] }).getByRole("radio", { name: "5 of 5" }).check();
      const reflectionRegion = main.getByRole("region", { name: REFLECTION_TITLE, exact: true });
      await reflectionRegion.getByRole("textbox", { name: PROMPTS[0] }).fill(`Went well ${who} ${RUN}`);
      await reflectionRegion.getByRole("textbox", { name: PROMPTS[2] }).fill(`Learned ${who} ${RUN}`);
      await reflectionRegion.getByRole("textbox", { name: PROMPTS[2] }).blur();

      // Saved for the account, per item.
      await expect
        .poll(
          async () => {
            const row = await prisma.courseEnrollment.findFirst({
              where: { userId: people[who].userId, course: { slug: SLUG } },
              select: { responses: true },
            });
            const items = (row?.responses as { items?: Record<string, unknown> } | null)?.items ?? {};
            return Object.keys(items).sort();
          },
          { timeout: 20_000 }
        )
        .toEqual([`reflection/${rating.id}`, `reflection/${reflection.id}`].sort());

      await page.goto("/en/learner/comp-card");
      const courses = page.getByRole("region", { name: "From your courses" });
      await expect(courses.getByRole("heading", { name: TITLE })).toBeVisible({ timeout: 20_000 });
      await expect(courses.getByText(`Went well ${who} ${RUN}`)).toBeVisible();
      await expect(courses.getByText(`Learned ${who} ${RUN}`)).toBeVisible();
      await expect(courses.getByText(STATEMENTS[0])).toBeVisible();
      await page.screenshot({ path: `test-results/lesson-answers-${who}.png`, fullPage: true });
    });
  }
});
