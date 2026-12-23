"use server";

/**
 * D120: a created course's Comp Card sections, chosen on its page in Manage
 * courses. Live when saved, like the references (D33): the learner's Comp
 * Card reads them on every request.
 *
 * - Editors only: canEditContent (editors, partner admins, admins).
 * - Built-in courses have none: their Course row may not exist.
 * - The Course row is taken FOR SHARE (lockCourse), never FOR UPDATE; the
 *   sections row by a Prisma upsert, whose update holds its row lock to the
 *   end of the transaction, so two editors' saves run one at a time, and a
 *   learner's answer (saveCourseCardAnswers, which takes the row FOR SHARE)
 *   is written either before a save, and counted by it, or after, under
 *   the sections it saved.
 * - A save sends back the fingerprint of what it started from (`base`, D39;
 *   null for a course with no sections): when someone else saved since, it
 *   is refused as "changed-elsewhere" and nothing is written.
 * - The whole list is checked (checkCourseCompCard): refused, never cut or
 *   partly saved; a section or question a learner answered can't be
 *   removed, only hidden. An empty list removes the row: the course then
 *   adds nothing to its learners' cards.
 * - Audited against the course (its slug) with the number of sections,
 *   never their text.
 */

import { Prisma } from "@prisma/client";
import { getCurrentUser, getProjectMemberships } from "@/lib/auth-helpers";
import { canEditContent } from "@/lib/permissions";
import { prisma } from "@/lib/prisma";
import { COURSE_DEFS } from "@/data/course";
import { getCourse } from "@/lib/cms";
import { isContentLocale } from "@/lib/cms/course-admin-types";
import { getLearnerCourse } from "@/lib/cms/learner-course";
import { PROJECT, SLUG, isVersion, lockCourse } from "@/lib/cms/sections/store.server";
import { ChangedElsewhere, fingerprint } from "@/lib/cms/stored-json";
import { courseSources, type CourseSources } from "@/lib/comp-card-evidence";
import {
  answerKey,
  checkCourseCompCard,
  parseCourseCompCard,
  type CourseCompCardContent,
  type CourseCompCardRefusal,
} from "@/lib/comp-card-sections";

export type SaveCourseCompCardResult =
  | { ok: true; base: string | null; saved: CourseCompCardContent; answered: string[] }
  | { ok: false; error: "forbidden" | "not-found" | "built-in" | "changed-elsewhere" }
  | ({ ok: false } & CourseCompCardRefusal);

export interface CourseCompCardForEditor {
  content: CourseCompCardContent;
  base: string | null;
  /** answerKey of every question a learner has answered: those can only be hidden. */
  answered: string[];
}

async function requireEditor() {
  const user = await getCurrentUser();
  if (!user) return null;
  const roles = (await getProjectMemberships(PROJECT)).map((m) => m.role);
  return canEditContent(roles) ? user : null;
}

const isBundled = (slug: string) => Object.prototype.hasOwnProperty.call(COURSE_DEFS, slug);

/** The fingerprint a save is checked against: none for a course with no sections. */
const baseOf = (content: CourseCompCardContent) => (content.sections.length ? fingerprint(content) : null);

/** The questions of a course a learner has answered, by answerKey. */
async function answeredOf(client: Pick<Prisma.TransactionClient, "compCardAnswer">, courseId: string): Promise<string[]> {
  const rows = await client.compCardAnswer.findMany({
    where: { courseId },
    distinct: ["sectionId", "questionId"],
    select: { sectionId: true, questionId: true },
  });
  return rows.map((r) => answerKey(r.sectionId, r.questionId));
}

class Stop extends Error {
  constructor(readonly result: SaveCourseCompCardResult) {
    super("stop");
    this.name = "Stop";
  }
}

/**
 * Save a created course's Comp Card sections, the whole list. `base` is the
 * fingerprint the editor opened (loadCourseCompCardForEditor or the last
 * save's answer).
 */
export async function saveCourseCompCard(slug: string, value: unknown, base: string | null): Promise<SaveCourseCompCardResult> {
  const editor = await requireEditor();
  if (!editor) return { ok: false, error: "forbidden" };
  if (typeof slug !== "string" || !SLUG.test(slug) || !isVersion(base)) return { ok: false, error: "bad-input" };
  if (isBundled(slug)) return { ok: false, error: "built-in" };

  let saved: CourseCompCardContent = { v: 1, sections: [] };
  let answered: string[] = [];
  const write = () =>
    prisma.$transaction(async (tx) => {
      const course = await lockCourse(tx, slug, "share");
      if (!course) throw new Stop({ ok: false, error: "not-found" });
      if (course.meta === null) throw new Stop({ ok: false, error: "built-in" });
      const row = await tx.courseCompCard.upsert({
        where: { courseId: course.id },
        create: { courseId: course.id, content: { v: 1, sections: [] } },
        update: { updatedAt: new Date() },
        select: { content: true },
      });
      const stored = parseCourseCompCard(row.content);
      if (baseOf(stored) !== base) throw new ChangedElsewhere();
      answered = await answeredOf(tx, course.id);
      const checked = checkCourseCompCard(value, stored, new Set(answered));
      if (!checked.ok) throw new Stop(checked);
      saved = checked.value;
      if (saved.sections.length) {
        await tx.courseCompCard.update({
          where: { courseId: course.id },
          data: { content: saved as unknown as Prisma.InputJsonValue },
        });
      } else {
        await tx.courseCompCard.delete({ where: { courseId: course.id } });
      }
    });

  try {
    try {
      await write();
    } catch (error) {
      // Two first saves of a course's sections can both try to create its
      // row; the later one tries again, and then takes (and waits for) it.
      if ((error as { code?: string }).code !== "P2002") throw error;
      await write();
    }
  } catch (error) {
    if (error instanceof ChangedElsewhere) return { ok: false, error: "changed-elsewhere" };
    if (error instanceof Stop) return error.result;
    throw error;
  }

  await prisma.auditLog.create({
    data: {
      projectId: PROJECT,
      actorId: editor.id,
      action: "course.comp_card_saved",
      entity: "Course",
      entityId: slug,
      metadata: { sections: saved.sections.length },
    },
  });
  return { ok: true, base: baseOf(saved), saved, answered };
}

/**
 * A created course's Comp Card sections as its editor opens them, with the
 * base its next save sends and the questions learners have answered. Null
 * for anyone who can't edit content, and for a course that is built in,
 * unknown, or not a course slug at all.
 */
export async function loadCourseCompCardForEditor(slug: string): Promise<CourseCompCardForEditor | null> {
  const editor = await requireEditor();
  if (!editor) return null;
  if (typeof slug !== "string" || !SLUG.test(slug) || isBundled(slug)) return null;
  const course = await prisma.course.findUnique({
    where: { projectId_slug: { projectId: PROJECT, slug } },
    select: { id: true, meta: true, compCardSections: { select: { content: true } } },
  });
  if (!course || course.meta === null) return null;
  const content = parseCourseCompCard(course.compCardSections?.content);
  return { content, base: baseOf(content), answered: await answeredOf(prisma, course.id) };
}

/**
 * D122: the lessons and questions each ready-made section of a created
 * course draws from, as its learners get them, in a content language: the
 * panel names them, so editors see their own questions rather than a kind
 * of section. Null for anyone who can't edit content, and for a course
 * that is built in, unknown, or not a course slug at all.
 */
export async function loadCompCardSources(slug: string, lang: string): Promise<CourseSources | null> {
  const editor = await requireEditor();
  if (!editor) return null;
  if (typeof slug !== "string" || !SLUG.test(slug) || isBundled(slug) || !isContentLocale(lang)) return null;
  const base = await getCourse(PROJECT, slug, lang);
  return base ? courseSources(await getLearnerCourse(PROJECT, slug, lang, base)) : null;
}
