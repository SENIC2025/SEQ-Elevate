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
  | Extract<ResolvedCardSection, { kind: "own" | "presentation" }>;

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
 * The partners' own sections and the course presentation always show.
 */
export function shownSections(card: CourseCard, opts: { quiz: boolean }): CourseCardSection[] {
  return card.sections.filter((s) =>
    s.kind === "own" || s.kind === "presentation" ? true : s.items.length > 0 && (opts.quiz || s.kind !== "quiz")
  );
}

/**
 * The ready-made sections a facilitator never gets: the learner wrote them
 * in the course beside "Facilitators don't read what you write here."
 * (D93's line by every reflection), so they stay on the learner's own card
 * and printout, whatever the learner shares (D120).
 */
export const LEARNER_ONLY_KINDS: readonly ReadyMadeKind[] = ["reflection", "rating"];

/**
 * A card's course part as a facilitator may read it: without the
 * learner-only sections, and without a course that then has nothing of the
 * learner's to show (its presentation is the course's text, not the
 * learner's, D121).
 */
export function forFacilitators(cards: readonly CourseCard[]): CourseCard[] {
  return cards
    .map((c) => ({
      ...c,
      sections: c.sections.filter(
        (s) => s.kind === "own" || s.kind === "presentation" || !LEARNER_ONLY_KINDS.includes(s.kind)
      ),
    }))
    .filter((c) => c.sections.some((s) => s.kind === "own" || (s.kind !== "presentation" && s.items.length > 0)));
}

