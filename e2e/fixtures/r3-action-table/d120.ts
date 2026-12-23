import { NOT_EDITORS, PERSONAS, THROWN, answers, forbidden, type Ctx, type Persona, type Row } from "./kit";

/**
 * The action table's rows for D120's Comp Card sections: every export of
 * src/app/actions/course-comp-card.ts, and the two actions D120 adds to
 * learner.ts and facilitator.ts. A course's sections are written and read
 * for editing by its editors, partner admins and ADMINs only; a learner's
 * answers are saved for their own account only; a card's course sections
 * are read by the facilitators of the learner's organisation only, when
 * the card is shared with them. Everyone else is refused and nothing
 * changes.
 *
 * The new tables (CourseCompCard, CompCardAnswer) aren't the kit's: a call
 * that slipped through would write the run's text, which the refused
 * sections and answers below carry, and the CompCard and AuditLog rows the
 * kit compares.
 */

const SECTIONS = "src/app/actions/course-comp-card.ts";
const LEARNER = "src/app/actions/learner.ts";
const FACILITATOR = "src/app/actions/facilitator.ts";

/** Posted to the course's page in "Manage courses", where the editor is. */
const coursePage = (c: Ctx) => `/en/content/courses/${c.world.course.slug}`;

/** A refused learner save and a call with no session: the learner actions' answer. */
const otherAccount = (refused: unknown) => (as: Persona) => (as === "anonymous" ? THROWN : answers(refused));

/** A section of the partners' own, as the editor sends it: the run's text, so one that slips through is found. */
export const refusedSections = (c: Ctx) => ({
  v: 1,
  sections: [
    { id: "c-refused1", kind: "quiz" },
    { id: "c-refused2", kind: "own", title: { en: `Refused ${c.run}` }, questions: [{ id: "q-refused1", type: "long", text: { en: `Refused ${c.run}?` } }] },
  ],
});

export const rows: Row[] = [
  {
    kind: "call",
    file: SECTIONS,
    name: "saveCourseCompCard",
    page: coursePage,
    args: (c) => [c.world.course.slug, refusedSections(c), null],
    refuse: NOT_EDITORS,
    outcome: forbidden,
    tables: ["Course", "AuditLog"],
    why: "a course's Comp Card sections are chosen by its editors only (D120), never a facilitator or a learner",
  },
  {
    kind: "call",
    file: SECTIONS,
    name: "loadCourseCompCardForEditor",
    page: coursePage,
    args: (c) => [c.world.course.slug],
    refuse: NOT_EDITORS,
    outcome: () => answers(null),
    tables: ["Course", "AuditLog"],
    control: {
      as: "EA",
      answer: (r) => typeof r === "object" && r !== null && typeof (r as { content?: unknown }).content === "object",
      what: "the course's Comp Card sections, with the answered questions",
    },
    why: "a course's Comp Card sections are read for editing by its editors only (D120)",
  },
  {
    kind: "call",
    file: SECTIONS,
    name: "loadCompCardSources",
    page: coursePage,
    args: (c) => [c.world.course.slug, "en"],
    refuse: NOT_EDITORS,
    outcome: () => answers(null),
    tables: ["Course", "AuditLog"],
    control: {
      as: "EA",
      answer: (r) => typeof r === "object" && r !== null && Array.isArray((r as { reflection?: unknown }).reflection),
      what: "the lessons and questions each ready-made section draws from",
    },
    why: "the questions a course's Comp Card sections draw from, which a course not yet published has too, are read for editing by its editors only (D122)",
  },
  {
    kind: "call",
    file: LEARNER,
    name: "saveCourseCardAnswers",
    page: "/en/learner/comp-card",
    args: (c) => [c.world.course.slug, { "c-refused2/q-refused1": `Overwritten ${c.run}` }, c.target.userId],
    refuse: PERSONAS,
    partnerAdmin: "anyone",
    outcome: otherAccount({ ok: false, error: "other-account" }),
    tables: ["CompCard", "AuditLog"],
    why: "a learner's answers to a course's Comp Card questions are saved only for the account they were loaded for (D120)",
  },
  {
    kind: "call",
    file: FACILITATOR,
    name: "loadSharedCourseCards",
    page: "/en/facilitator",
    args: (c) => [c.target.userId, "en"],
    refuse: PERSONAS,
    partnerAdmin: "scope",
    outcome: () => answers(null),
    tables: ["CompCard", "AuditLog"],
    why: "a Comp Card's course sections are read only by the facilitators the card is shared with, in their own organisation (D120)",
  },
];
