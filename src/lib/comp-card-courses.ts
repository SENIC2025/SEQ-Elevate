/**
 * D120: one course's part of a learner's Comp Card, as the Comp Card page,
 * its printed card and a facilitator's view of a shared card draw it.
 * Client-safe types and the one rule they share; the server builds them in
 * comp-card-courses.server.ts.
 */

import type { Locale } from "@/lib/cms/types";
import type { EvidenceItem, QuizEvidence } from "./comp-card-evidence";
import type { CardSectionId, ReadyMadeKind, ResolvedCardSection, StoredCardAnswer } from "./comp-card-sections";

export type CourseCardSection =
  | { id: CardSectionId; kind: Exclude<ReadyMadeKind, "quiz">; items: EvidenceItem[] }
  | { id: CardSectionId; kind: "quiz"; items: QuizEvidence[] }
  | Extract<ResolvedCardSection, { kind: "own" }>;

export interface CourseCard {
  slug: string;
  /** The course's title, in `locale`. */
  title: string;
  /** The language the course's text is in (its effective content language, D90). */
  locale: Locale;
  sections: CourseCardSection[];
  /** The learner's answers to the course's own questions, by answerKey. */
  answers: Record<string, StoredCardAnswer>;
}

/**
 * The sections a viewer sees: a ready-made section only when the learner
 * answered something in it; `quiz: false` leaves quiz scores out (the
 * printed card, unless the learner ticked to include them, D114 Q11).
 */
export function shownSections(card: CourseCard, opts: { quiz: boolean }): CourseCardSection[] {
  return card.sections.filter((s) => (s.kind === "own" ? true : s.items.length > 0 && (opts.quiz || s.kind !== "quiz")));
}
