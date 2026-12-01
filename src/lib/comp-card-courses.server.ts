import "server-only";

/**
 * D120: the course part of a learner's Comp Card, for the learner's own
 * page and for a facilitator reading a card shared with them (the caller
 * decides who may read it: comp-card-visibility.ts).
 *
 * Every course the learner has started whose Comp Card sections include a
 * visible one, most recently active first. Each course's text is read in
 * the language its learners get it in (learnerContentLocale, D90), as the
 * course player shows it; the ready-made sections are drawn from the
 * learner's answers in that course (comp-card-evidence.ts), the partners'
 * own sections come with the learner's answers to the questions shown
 * (an answer to a hidden question is never sent). A course that
 * can't be read is left out and logged (the rest of the card still shows).
 */

import { prisma } from "@/lib/prisma";
import { getCourse } from "@/lib/cms";
import { getLearnerCourse } from "@/lib/cms/learner-course";
import { learnerContentLocale } from "@/lib/cms/language-ready";
import type { Locale } from "@/lib/cms/types";
import { answersOfEnrolment, courseEvidence, NO_EVIDENCE } from "./comp-card-evidence";
import { answerKey, isReadyMadeKind, learnerSections, parseCourseCompCard, type StoredCardAnswer } from "./comp-card-sections";
import type { CourseCard, CourseCardSection } from "./comp-card-courses";

const PROJECT = "seq-elevate";

export async function courseCardsFor(
  learner: { userId: string; compCardId: string | null },
  requested: Locale
): Promise<CourseCard[]> {
  const rows = await prisma.courseEnrollment.findMany({
    where: { userId: learner.userId, course: { projectId: PROJECT, compCardSections: { isNot: null } } },
    orderBy: { updatedAt: "desc" },
    select: {
      simulationChoice: true,
      simulationCorrect: true,
      scenarioRoot: true,
      scenarioFollowup: true,
      reflection: true,
      assessment: true,
      responses: true,
      course: { select: { id: true, slug: true, compCardSections: { select: { content: true } } } },
    },
  });
  if (!rows.length) return [];

  const stored = learner.compCardId
    ? await prisma.compCardAnswer.findMany({
        where: { compCardId: learner.compCardId, courseId: { in: rows.map((r) => r.course.id) } },
        select: { courseId: true, sectionId: true, questionId: true, text: true, scale: true },
      })
    : [];

  const cards: CourseCard[] = [];
  for (const row of rows) {
    try {
      const { slug } = row.course;
      const locale = await learnerContentLocale(PROJECT, slug, requested);
      const resolved = learnerSections(parseCourseCompCard(row.course.compCardSections?.content), locale);
      if (!resolved.length) continue;
      const base = await getCourse(PROJECT, slug, locale);
      if (!base) continue;
      const evidence = resolved.some((s) => isReadyMadeKind(s.kind))
        ? courseEvidence(await getLearnerCourse(PROJECT, slug, locale, base, { requested }), answersOfEnrolment(row))
        : NO_EVIDENCE;

      const sections: CourseCardSection[] = resolved.map((s) =>
        s.kind === "own" || s.kind === "presentation" ? s : s.kind === "quiz" ? { id: s.id, kind: "quiz", items: evidence.quiz } : { id: s.id, kind: s.kind, items: evidence[s.kind] }
      );
      // Only the answers to questions shown now: one to a hidden question
      // (or section) stays stored, and leaves the server for no one.
      const shown = new Set(
        resolved.flatMap((s) => (s.kind === "own" ? s.questions.map((q) => answerKey(s.id, q.id)) : []))
      );
      const answers: Record<string, StoredCardAnswer> = {};
      for (const a of stored) {
        const key = answerKey(a.sectionId, a.questionId);
        if (a.courseId === row.course.id && shown.has(key)) answers[key] = { text: a.text, scale: a.scale };
      }
      cards.push({ slug, title: base.title, locale, sections, answers });
    } catch (error) {
      console.error("[comp-card] a course's sections couldn't be read", { slug: row.course.slug, error });
    }
  }
  return cards;
}
