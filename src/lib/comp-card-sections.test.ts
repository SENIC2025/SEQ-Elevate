import { describe, expect, it } from "vitest";
import {
  COMP_CARD_SECTION_LIMITS,
  EMPTY_COURSE_COMP_CARD,
  MAX_ANSWERS_PER_SAVE,
  answerKey,
  checkCourseCompCard,
  learnerSections,
  listLines,
  newCardId,
  parseCardAnswers,
  parseCourseCompCard,
  textIn,
  type CourseCompCardContent,
  type StoredCardAnswer,
} from "./comp-card-sections";
import { COMP_CARD_TEXT_MAX } from "./comp-card-visibility";

const S1 = "c-aaaaaaaa";
const S2 = "c-bbbbbbbb";
const S3 = "c-cccccccc";
const Q1 = "q-11111111";
const Q2 = "q-22222222";
const Q3 = "q-33333333";

const own = (id: string, questions: object[], extra: object = {}) => ({
  id,
  kind: "own",
  title: { en: "Self-assessment", de: "Selbsteinschätzung" },
  questions,
  ...extra,
});
const q = (id: string, type = "long", extra: object = {}) => ({ id, type, text: { en: `Question ${id}` }, ...extra });

const STORED: CourseCompCardContent = parseCourseCompCard({
  v: 1,
  sections: [{ id: S1, kind: "reflection" }, own(S2, [q(Q1), q(Q2, "scale")])],
});

describe("parseCourseCompCard (stored JSON, untrusted)", () => {
  it("reads a valid row as stored", () => {
    expect(STORED.sections).toHaveLength(2);
    expect(STORED.sections[1]).toMatchObject({ kind: "own", questions: [{ id: Q1, type: "long" }, { id: Q2, type: "scale" }] });
  });

  it("is no sections at all for anything but version 1", () => {
    expect(parseCourseCompCard(null)).toEqual({ v: 1, sections: [] });
    expect(parseCourseCompCard({ v: 2, sections: [] })).toEqual({ v: 1, sections: [] });
    expect(parseCourseCompCard({ v: 1 })).toEqual({ v: 1, sections: [] });
  });

  it("leaves out bad ids, repeated ids, a second ready-made of a kind and unknown kinds", () => {
    const parsed = parseCourseCompCard({
      v: 1,
      sections: [
        { id: S1, kind: "quiz" },
        { id: S1, kind: "practice" },
        { id: S2, kind: "quiz" },
        { id: "c-bad", kind: "scenario" },
        { id: S3, kind: "video" },
      ],
    });
    expect(parsed.sections).toEqual([{ id: S1, kind: "quiz" }]);
  });

  it("drops questions of unknown type or repeated id, and text in other languages or blank", () => {
    const parsed = parseCourseCompCard({
      v: 1,
      sections: [
        own(S1, [q(Q1), q(Q1), q(Q2, "essay"), { id: Q3, type: "short", text: { en: "Ok", fr: "Non", de: "  " } }], { hidden: true }),
      ],
    });
    const s = parsed.sections[0];
    expect(s).toMatchObject({ hidden: true });
    expect(s.kind === "own" && s.questions).toEqual([q(Q1), { id: Q3, type: "short", text: { en: "Ok" } }]);
  });

  it("keeps at most the section limit", () => {
    const many = Array.from({ length: 20 }, (_, i) => own(`c-${String(i).padStart(8, "0")}`, [q(`q-${String(i).padStart(8, "0")}`)]));
    expect(parseCourseCompCard({ v: 1, sections: many }).sections).toHaveLength(COMP_CARD_SECTION_LIMITS.sections);
  });
});

describe("checkCourseCompCard (the editor's save)", () => {
  const none = new Set<string>();

  it("accepts a valid list, cleaning and trimming text and dropping blank languages", () => {
    const r = checkCourseCompCard(
      { v: 1, sections: [{ id: S1, kind: "practice", hidden: false }, own(S2, [{ id: Q1, type: "short", text: { en: " Line\none\u0000 ", de: "   " } }], { intro: { en: "Two\nlines" } })] },
      EMPTY_COURSE_COMP_CARD,
      none
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.sections[0]).toEqual({ id: S1, kind: "practice" });
    expect(r.value.sections[1]).toMatchObject({ intro: { en: "Two\nlines" }, questions: [{ text: { en: "Line one" } }] });
  });

  it("refuses malformed input", () => {
    for (const input of [null, { v: 2, sections: [] }, { v: 1, sections: [{ id: "x", kind: "quiz" }] }, { v: 1, sections: [{ id: S1, kind: "quiz", hidden: "yes" }] }]) {
      expect(checkCourseCompCard(input, EMPTY_COURSE_COMP_CARD, none)).toEqual({ ok: false, error: "bad-input" });
    }
  });

  it("refuses a repeated ready-made kind and a repeated question id", () => {
    expect(checkCourseCompCard({ v: 1, sections: [{ id: S1, kind: "quiz" }, { id: S3, kind: "quiz" }] }, EMPTY_COURSE_COMP_CARD, none).ok).toBe(false);
    expect(checkCourseCompCard({ v: 1, sections: [own(S1, [q(Q1)]), own(S2, [q(Q1)])] }, EMPTY_COURSE_COMP_CARD, none).ok).toBe(false);
  });

  it("needs English for a title and every question", () => {
    expect(checkCourseCompCard({ v: 1, sections: [own(S1, [q(Q1)], { title: { de: "Nur Deutsch" } })] }, EMPTY_COURSE_COMP_CARD, none)).toEqual({
      ok: false,
      error: "english-missing",
      section: 0,
      field: "title",
    });
    expect(checkCourseCompCard({ v: 1, sections: [own(S1, [q(Q1), { id: Q2, type: "short", text: { el: "Μόνο" } }])] }, EMPTY_COURSE_COMP_CARD, none)).toEqual({
      ok: false,
      error: "english-missing",
      section: 0,
      field: "question",
      question: 1,
    });
  });

  it("refuses text over the limits, naming the field and language, never cutting it", () => {
    const long = "x".repeat(COMP_CARD_SECTION_LIMITS.titleChars + 1);
    expect(checkCourseCompCard({ v: 1, sections: [own(S1, [q(Q1)], { title: { en: "Ok", de: long } })] }, EMPTY_COURSE_COMP_CARD, none)).toEqual({
      ok: false,
      error: "too-long",
      section: 0,
      field: "title",
      locale: "de",
    });
    const longQ = "y".repeat(COMP_CARD_SECTION_LIMITS.questionChars + 1);
    expect(checkCourseCompCard({ v: 1, sections: [own(S1, [{ id: Q1, type: "long", text: { en: longQ } }])] }, EMPTY_COURSE_COMP_CARD, none)).toMatchObject({
      error: "too-long",
      field: "question",
      question: 0,
      locale: "en",
    });
  });

  it("limits sections and questions, and needs at least one question", () => {
    const sections = Array.from({ length: COMP_CARD_SECTION_LIMITS.sections + 1 }, (_, i) => ({ id: `c-${String(i).padStart(8, "0")}`, kind: "own" }));
    expect(checkCourseCompCard({ v: 1, sections }, EMPTY_COURSE_COMP_CARD, none)).toEqual({ ok: false, error: "too-many-sections" });
    const questions = Array.from({ length: COMP_CARD_SECTION_LIMITS.questions + 1 }, (_, i) => q(`q-${String(i).padStart(8, "0")}`));
    expect(checkCourseCompCard({ v: 1, sections: [own(S1, questions)] }, EMPTY_COURSE_COMP_CARD, none)).toEqual({ ok: false, error: "too-many-questions", section: 0 });
    expect(checkCourseCompCard({ v: 1, sections: [own(S1, [])] }, EMPTY_COURSE_COMP_CARD, none)).toEqual({ ok: false, error: "no-questions", section: 0 });
  });

  it("keeps a stored question's type and section, and a stored section's kind", () => {
    expect(checkCourseCompCard({ v: 1, sections: [{ id: S1, kind: "reflection" }, own(S2, [q(Q1, "short"), q(Q2, "scale")])] }, STORED, none)).toEqual({
      ok: false,
      error: "type-changed",
      section: 1,
      question: 0,
    });
    expect(checkCourseCompCard({ v: 1, sections: [own(S3, [q(Q1)]), own(S2, [q(Q2, "scale")])] }, STORED, none)).toEqual({ ok: false, error: "bad-input" });
    expect(checkCourseCompCard({ v: 1, sections: [{ id: S1, kind: "quiz" }] }, STORED, none)).toEqual({ ok: false, error: "bad-input" });
    expect(checkCourseCompCard({ v: 1, sections: [{ id: S2, kind: "quiz" }] }, STORED, none)).toEqual({ ok: false, error: "bad-input" });
  });

  it("refuses removing an answered question or section, naming it; hiding it is fine", () => {
    const answered = new Set([answerKey(S2, Q2)]);
    expect(checkCourseCompCard({ v: 1, sections: [own(S2, [q(Q1)])] }, STORED, answered)).toEqual({
      ok: false,
      error: "answered-removed",
      names: [`Question ${Q2}`],
    });
    expect(checkCourseCompCard({ v: 1, sections: [] }, STORED, answered)).toEqual({ ok: false, error: "answered-removed", names: ["Self-assessment"] });
    const hidden = checkCourseCompCard({ v: 1, sections: [own(S2, [q(Q1), q(Q2, "scale", { hidden: true })], { hidden: true })] }, STORED, answered);
    expect(hidden.ok).toBe(true);
  });

  it("removes an unanswered question or section", () => {
    expect(checkCourseCompCard({ v: 1, sections: [] }, STORED, new Set()).ok).toBe(true);
  });
});

describe("textIn and learnerSections", () => {
  it("falls back to English, then the first written, and says which", () => {
    expect(textIn({ en: "Hello", de: "Hallo" }, "de")).toEqual({ text: "Hallo" });
    expect(textIn({ en: "Hello" }, "el")).toEqual({ text: "Hello", lang: "en" });
    expect(textIn({ de: "Hallo" }, "el")).toEqual({ text: "Hallo", lang: "de" });
    expect(textIn(undefined, "en")).toEqual({ text: "" });
  });

  it("leaves out hidden sections, hidden questions and sections with no visible question", () => {
    const content = parseCourseCompCard({
      v: 1,
      sections: [
        { id: S1, kind: "quiz", hidden: true },
        own(S2, [q(Q1, "long", { hidden: true })]),
        own(S3, [q(Q2, "short"), q(Q3, "scale", { hidden: true })], { intro: { en: "Intro" } }),
      ],
    });
    expect(learnerSections(content, "de")).toEqual([
      {
        id: S3,
        kind: "own",
        title: "Selbsteinschätzung",
        intro: "Intro",
        introLang: "en",
        questions: [{ id: Q2, type: "short", text: `Question ${Q2}`, lang: "en" }],
      },
    ]);
  });
});

describe("parseCardAnswers (a learner's save)", () => {
  const content = parseCourseCompCard({
    v: 1,
    sections: [own(S1, [q(Q1, "short"), q(Q2, "scale"), q(Q3, "long", { hidden: true })]), own(S2, [q("q-44444444")], { hidden: true })],
  });
  const none = new Map<string, StoredCardAnswer>();

  it("accepts text, a scale value and clears", () => {
    const r = parseCardAnswers({ [answerKey(S1, Q1)]: " one\nline ", [answerKey(S1, Q2)]: 4 }, content, none);
    expect(r).toEqual({
      ok: true,
      writes: [
        { sectionId: S1, questionId: Q1, text: " one line ", scale: null },
        { sectionId: S1, questionId: Q2, text: "", scale: 4 },
      ],
    });
    expect(parseCardAnswers({ [answerKey(S1, Q1)]: "   ", [answerKey(S1, Q2)]: null }, content, none)).toEqual({
      ok: true,
      writes: [
        { sectionId: S1, questionId: Q1, clear: true },
        { sectionId: S1, questionId: Q2, clear: true },
      ],
    });
  });

  it("refuses hidden, removed and unknown questions as gone", () => {
    expect(parseCardAnswers({ [answerKey(S1, Q3)]: "x" }, content, none)).toEqual({ ok: false, error: "gone", key: answerKey(S1, Q3) });
    expect(parseCardAnswers({ [answerKey(S2, "q-44444444")]: "x" }, content, none)).toMatchObject({ error: "gone" });
    expect(parseCardAnswers({ [answerKey(S1, "q-99999999")]: "x" }, content, none)).toMatchObject({ error: "gone" });
  });

  it("refuses the wrong type and malformed keys", () => {
    expect(parseCardAnswers({ [answerKey(S1, Q2)]: 6 }, content, none)).toEqual({ ok: false, error: "bad-input" });
    expect(parseCardAnswers({ [answerKey(S1, Q2)]: "4" }, content, none)).toEqual({ ok: false, error: "bad-input" });
    expect(parseCardAnswers({ [answerKey(S1, Q1)]: 3 }, content, none)).toEqual({ ok: false, error: "bad-input" });
    expect(parseCardAnswers({ "c-aaaaaaaa/q-11111111/x": "a" }, content, none)).toEqual({ ok: false, error: "bad-input" });
    expect(parseCardAnswers([], content, none)).toEqual({ ok: false, error: "bad-input" });
    const tooMany = Object.fromEntries(Array.from({ length: MAX_ANSWERS_PER_SAVE + 1 }, (_, i) => [`k${i}`, "a"]));
    expect(parseCardAnswers(tooMany, content, none)).toEqual({ ok: false, error: "bad-input" });
  });

  it("refuses text over the limit only when it grows", () => {
    const long = "z".repeat(COMP_CARD_TEXT_MAX + 5);
    const key = answerKey(S1, Q1);
    expect(parseCardAnswers({ [key]: long }, content, none)).toEqual({ ok: false, error: "too-long", key });
    const stored = new Map([[key, { text: "z".repeat(COMP_CARD_TEXT_MAX + 10), scale: null }]]);
    expect(parseCardAnswers({ [key]: long }, content, stored).ok).toBe(true);
  });
});

describe("newCardId", () => {
  it("makes ids of the stored shape", () => {
    let n = 0;
    const id = newCardId("c", (max) => n++ % max);
    expect(id).toMatch(/^c-[a-z0-9]{8}$/);
    expect(newCardId("q", () => 0)).toBe("q-aaaaaaaa");
  });
});

describe("the course presentation (D121)", () => {
  const none = new Set<string>();
  const presentation = (extra: object = {}) => ({ id: S1, kind: "presentation", ...extra });

  it("is read from storage at most once, with its texts per content language", () => {
    const parsed = parseCourseCompCard({
      v: 1,
      sections: [
        presentation({ description: { en: "About", xx: "?", de: "  " }, competences: { en: "A\nB" }, outcomes: "not text", hidden: true }),
        { id: S2, kind: "presentation", description: { en: "Second" } },
      ],
    });
    expect(parsed.sections).toEqual([{ id: S1, kind: "presentation", description: { en: "About" }, competences: { en: "A\nB" }, hidden: true }]);
  });

  it("is saved with its texts cleaned, and needs English in one of them", () => {
    const r = checkCourseCompCard(
      { v: 1, sections: [presentation({ competences: { en: " Think\u0000 critically\nDecide ", de: "Kritisch denken" } }), own(S2, [q(Q1)])] },
      EMPTY_COURSE_COMP_CARD,
      none
    );
    expect(r.ok && r.value.sections[0]).toEqual({ id: S1, kind: "presentation", competences: { en: "Think critically\nDecide", de: "Kritisch denken" } });
    for (const sent of [presentation(), presentation({ description: { de: "Nur Deutsch" } })]) {
      expect(checkCourseCompCard({ v: 1, sections: [sent] }, EMPTY_COURSE_COMP_CARD, none)).toEqual({
        ok: false,
        error: "english-missing",
        section: 0,
        field: "presentation",
      });
    }
  });

  it("refuses a description or list over its limit, naming it and the language", () => {
    const long = "x".repeat(COMP_CARD_SECTION_LIMITS.descriptionChars + 1);
    expect(checkCourseCompCard({ v: 1, sections: [presentation({ description: { en: "Ok", el: long } })] }, EMPTY_COURSE_COMP_CARD, none)).toEqual({
      ok: false,
      error: "too-long",
      section: 0,
      field: "description",
      locale: "el",
    });
    const longList = "y\n".repeat(COMP_CARD_SECTION_LIMITS.listChars);
    expect(checkCourseCompCard({ v: 1, sections: [presentation({ outcomes: { en: longList } })] }, EMPTY_COURSE_COMP_CARD, none)).toMatchObject({
      error: "too-long",
      field: "outcomes",
    });
  });

  it("is at most one per course, and a stored section keeps its kind", () => {
    const two = { v: 1, sections: [presentation({ description: { en: "A" } }), { id: S2, kind: "presentation", description: { en: "B" } }] };
    expect(checkCourseCompCard(two, EMPTY_COURSE_COMP_CARD, none)).toEqual({ ok: false, error: "bad-input" });
    // S2 is stored as a section of the partners' own.
    expect(checkCourseCompCard({ v: 1, sections: [{ id: S2, kind: "presentation", description: { en: "B" } }] }, STORED, none)).toEqual({
      ok: false,
      error: "bad-input",
    });
  });

  it("reaches learners as lists, each text in their language or marked as another, and not when hidden or empty", () => {
    const content = parseCourseCompCard({
      v: 1,
      sections: [
        presentation({
          description: { en: "About this course", de: "Über diesen Kurs" },
          competences: { en: "- Critical thinking\n\n• Decision making" },
          outcomes: { en: "1. Spot a shortcut\n2) Ask a question" },
        }),
      ],
    });
    expect(learnerSections(content, "de")).toEqual([
      {
        id: S1,
        kind: "presentation",
        description: "Über diesen Kurs",
        competences: ["Critical thinking", "Decision making"],
        competencesLang: "en",
        outcomes: ["Spot a shortcut", "Ask a question"],
        outcomesLang: "en",
      },
    ]);
    const hidden = parseCourseCompCard({ v: 1, sections: [presentation({ description: { en: "A" }, hidden: true })] });
    expect(learnerSections(hidden, "en")).toEqual([]);
    expect(learnerSections(parseCourseCompCard({ v: 1, sections: [presentation()] }), "en")).toEqual([]);
  });

  it("has nothing to answer", () => {
    const content = parseCourseCompCard({ v: 1, sections: [presentation({ description: { en: "A" } })] });
    expect(parseCardAnswers({ [answerKey(S1, Q1)]: "x" }, content, new Map())).toEqual({ ok: false, error: "gone", key: answerKey(S1, Q1) });
  });

  it("splits a list by line, dropping blank lines and pasted bullets or numbers", () => {
    expect(listLines(" - One\n\n* Two\n10. Ten\n2020 was a year\n–  Dash ")).toEqual(["One", "Two", "Ten", "2020 was a year", "Dash"]);
  });
});
