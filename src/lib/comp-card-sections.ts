/**
 * D120: the Comp Card sections a created course gives its learners, chosen
 * on the course's page, and the learners' answers to the partners' own
 * questions.
 *
 * CourseCompCard.content = { v: 1, sections: CardSection[] }, in the order
 * learners get them:
 *   - a ready-made section (practice, scenario, quiz, reflection, rating),
 *     each at most once: drawn from the learner's own answers in the course
 *     (comp-card-evidence.ts), nothing stored for it;
 *   - a section of the partners' own ("own"): a title, an optional
 *     introduction and 1–10 questions, each a short answer, a longer answer
 *     or a 1–5 scale, written in English and optionally in German and Greek;
 *   - the course presentation ("presentation", D121), at most once: a
 *     description, the competences and the key learning outcomes (one per
 *     line), as the course's own presentation gives them, under the
 *     course's title. Nothing to answer: it is the course's text.
 * Any section, and any question, can be hidden; hiding keeps every answer.
 * A section or question a learner has answered can't be removed (only
 * hidden), its id never changes section, and a question never changes type,
 * so a stored answer always means what it meant when it was given.
 *
 * Learners' answers are CompCardAnswer rows keyed by card, course, section
 * and question (answerKey).
 *
 * Pure and client-safe: the editor, the learner page, the server actions and
 * the tests share these rules.
 */

import { CONTENT_LOCALES } from "@/lib/cms/course-admin-types";
import type { LocalizedText } from "@/lib/cms/structure";
import { fallbackOrder, hasText } from "@/lib/cms/text-fallback";
import type { Locale } from "@/lib/cms/types";
import { COMP_CARD_TEXT_MAX } from "@/lib/comp-card-visibility";
import { cleanInlineText, cleanPlainText } from "@/lib/rich-text/sanitize";

/* ----------------------------------------------------------------- shape --- */

export const COMP_CARD_SECTION_LIMITS = {
  sections: 12,
  questions: 10,
  titleChars: 120,
  introChars: 600,
  questionChars: 300,
  /** The course presentation's description, and each of its two lists. */
  descriptionChars: 1500,
  listChars: 1500,
} as const;

/** The course presentation's texts, in the order the card shows them (D121). */
export const PRESENTATION_FIELDS = ["description", "competences", "outcomes"] as const;
export type PresentationField = (typeof PRESENTATION_FIELDS)[number];

/** The ready-made sections, in the order the editor offers them. */
export const READY_MADE_KINDS = ["practice", "scenario", "quiz", "reflection", "rating"] as const;
export type ReadyMadeKind = (typeof READY_MADE_KINDS)[number];
export const isReadyMadeKind = (v: unknown): v is ReadyMadeKind =>
  (READY_MADE_KINDS as readonly unknown[]).includes(v);

export const QUESTION_TYPES = ["short", "long", "scale"] as const;
export type QuestionType = (typeof QUESTION_TYPES)[number];
const isQuestionType = (v: unknown): v is QuestionType => (QUESTION_TYPES as readonly unknown[]).includes(v);

/** A section: "c-" + 8 × [a-z0-9]; a question: "q-" + 8 × [a-z0-9]. */
export type CardSectionId = `c-${string}`;
export type CardQuestionId = `q-${string}`;
export const CARD_SECTION_ID = /^c-[a-z0-9]{8}$/;
export const CARD_QUESTION_ID = /^q-[a-z0-9]{8}$/;
export const isCardSectionId = (v: unknown): v is CardSectionId => typeof v === "string" && CARD_SECTION_ID.test(v);
export const isCardQuestionId = (v: unknown): v is CardQuestionId => typeof v === "string" && CARD_QUESTION_ID.test(v);

export interface CardQuestion {
  id: CardQuestionId;
  type: QuestionType;
  text: LocalizedText;
  hidden?: true;
}

export type CardSection =
  | { id: CardSectionId; kind: ReadyMadeKind; hidden?: true }
  | {
      id: CardSectionId;
      kind: "own";
      title: LocalizedText;
      intro?: LocalizedText;
      questions: CardQuestion[];
      hidden?: true;
    }
  | ({ id: CardSectionId; kind: "presentation"; hidden?: true } & Partial<Record<PresentationField, LocalizedText>>);
export type OwnSection = Extract<CardSection, { kind: "own" }>;
export type PresentationSection = Extract<CardSection, { kind: "presentation" }>;

/**
 * A list as the course presentation holds it: one item per line, blank
 * lines left out, and a bullet or number the editor pasted with it dropped
 * ("- ", "• ", "1. ", "2) ").
 */
export function listLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-–•*·]|\d{1,2}[.)])\s+/, "").trim())
    .filter(Boolean);
}

export interface CourseCompCardContent {
  v: 1;
  sections: CardSection[];
}

/** A course whose panel was never saved: nothing on its learners' cards (D120). */
export const EMPTY_COURSE_COMP_CARD: CourseCompCardContent = Object.freeze({
  v: 1,
  sections: Object.freeze([]) as unknown as CardSection[],
}) as CourseCompCardContent;

/** An answer's key: its section and question. */
export const answerKey = (sectionId: string, questionId: string) => `${sectionId}/${questionId}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Generated in the browser for something new; the server checks the shape and that it is free. */
export function newCardId<P extends "c" | "q">(prefix: P, random: (n: number) => number): `${P}-${string}` {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  return `${prefix}-${Array.from({ length: 8 }, () => chars[random(chars.length)]).join("")}`;
}

/* ---------------------------------------------------------------- stored --- */

/** Stored text per language: strings only, content languages only, blank ones left out. */
function storedText(raw: unknown): LocalizedText {
  const out: LocalizedText = {};
  if (!isRecord(raw)) return out;
  for (const [locale, text] of Object.entries(raw)) {
    if ((CONTENT_LOCALES as readonly string[]).includes(locale) && hasText(text)) out[locale as Locale] = text;
  }
  return out;
}

/**
 * A stored row's content, read as untrusted JSON (a direct database write
 * may have shaped it differently): another version is no sections at all;
 * a section or question that isn't this shape, a repeated id and a second
 * ready-made section of a kind are left out. Never throws.
 */
export function parseCourseCompCard(raw: unknown): CourseCompCardContent {
  if (!isRecord(raw) || raw.v !== 1 || !Array.isArray(raw.sections)) return { v: 1, sections: [] };
  const sections: CardSection[] = [];
  const ids = new Set<string>();
  const kinds = new Set<string>();
  const questionIds = new Set<string>();
  for (const s of raw.sections) {
    if (!isRecord(s) || !isCardSectionId(s.id) || ids.has(s.id)) continue;
    const hidden = s.hidden === true ? { hidden: true as const } : {};
    if (isReadyMadeKind(s.kind)) {
      if (kinds.has(s.kind)) continue;
      kinds.add(s.kind);
      ids.add(s.id);
      sections.push({ id: s.id, kind: s.kind, ...hidden });
      continue;
    }
    if (s.kind === "presentation") {
      if (kinds.has(s.kind)) continue;
      kinds.add(s.kind);
      ids.add(s.id);
      const fields: Partial<Record<PresentationField, LocalizedText>> = {};
      for (const f of PRESENTATION_FIELDS) {
        const text = storedText(s[f]);
        if (Object.keys(text).length) fields[f] = text;
      }
      sections.push({ id: s.id, kind: "presentation", ...fields, ...hidden });
      continue;
    }
    if (s.kind !== "own" || !Array.isArray(s.questions)) continue;
    const questions: CardQuestion[] = [];
    for (const q of s.questions) {
      if (!isRecord(q) || !isCardQuestionId(q.id) || questionIds.has(q.id) || !isQuestionType(q.type)) continue;
      questionIds.add(q.id);
      questions.push({ id: q.id, type: q.type, text: storedText(q.text), ...(q.hidden === true ? { hidden: true as const } : {}) });
    }
    const intro = storedText(s.intro);
    ids.add(s.id);
    sections.push({
      id: s.id,
      kind: "own",
      title: storedText(s.title),
      ...(Object.keys(intro).length ? { intro } : {}),
      questions,
      ...hidden,
    });
  }
  return { v: 1, sections: sections.slice(0, COMP_CARD_SECTION_LIMITS.sections) };
}

/* ------------------------------------------------------------------ save --- */

export type CourseCompCardRefusal =
  | { error: "bad-input" }
  | { error: "too-many-sections" }
  | { error: "too-many-questions" | "no-questions"; section: number }
  | {
      error: "too-long" | "english-missing";
      section: number;
      field: "title" | "intro" | "question" | PresentationField | "presentation";
      question?: number;
      locale?: Locale;
    }
  /** Answered by learners, so it can only be hidden: what each one is, in English. */
  | { error: "answered-removed"; names: string[] }
  | { error: "type-changed"; section: number; question: number };

export type CheckedCourseCompCard = ({ ok: true; value: CourseCompCardContent }) | ({ ok: false } & CourseCompCardRefusal);

/**
 * Text as an editor sends it, per language: cleaned (one line, or plain text
 * for an introduction), trimmed, blank languages left out. Refused, never
 * cut (D36): over `max` once cleaned, or over twice `max` before.
 */
function sentText(
  raw: unknown,
  max: number,
  multiline: boolean
): { ok: true; text: LocalizedText } | { ok: false; error: "bad-input" } | { ok: false; error: "too-long"; locale: Locale } {
  if (raw === undefined || raw === null) return { ok: true, text: {} };
  if (!isRecord(raw)) return { ok: false, error: "bad-input" };
  const text: LocalizedText = {};
  for (const [locale, value] of Object.entries(raw)) {
    if (!(CONTENT_LOCALES as readonly string[]).includes(locale) || typeof value !== "string") {
      return { ok: false, error: "bad-input" };
    }
    if (value.length > 2 * max) return { ok: false, error: "too-long", locale: locale as Locale };
    const clean = (multiline ? cleanPlainText(value) : cleanInlineText(value)).trim();
    if (clean.length > max) return { ok: false, error: "too-long", locale: locale as Locale };
    if (clean) text[locale as Locale] = clean;
  }
  return { ok: true, text };
}

/** What an answered section or question is called in a refusal: its English text, else any. */
function nameOf(text: LocalizedText | undefined, fallback: string): string {
  const t = text ?? {};
  return fallbackOrder(t, "en").map((k) => t[k as Locale]).find(hasText) ?? fallback;
}

/**
 * Check a whole course's sections as the editor sends them, against what is
 * stored and the answers learners have given (`answered`: answerKey of
 * every CompCardAnswer row of the course). Ids are the editor's for new
 * items, checked for their shape and that they are free; a stored id keeps
 * its section, its kind and (a question) its type. Every answered question
 * must still be there, in its section (hidden or not).
 */
export function checkCourseCompCard(
  input: unknown,
  stored: CourseCompCardContent,
  answered: ReadonlySet<string>
): CheckedCourseCompCard {
  const bad = { ok: false as const, error: "bad-input" as const };
  if (!isRecord(input) || input.v !== 1 || !Array.isArray(input.sections)) return bad;
  if (input.sections.length > COMP_CARD_SECTION_LIMITS.sections) return { ok: false, error: "too-many-sections" };

  const storedSections = new Map(stored.sections.map((s) => [s.id, s]));
  const storedQuestion = new Map<string, { section: string; type: QuestionType }>();
  for (const s of stored.sections) {
    if (s.kind === "own") for (const q of s.questions) storedQuestion.set(q.id, { section: s.id, type: q.type });
  }

  const sections: CardSection[] = [];
  const ids = new Set<string>();
  const kinds = new Set<string>();
  const questionIds = new Set<string>();
  for (const [index, s] of input.sections.entries()) {
    if (!isRecord(s) || !isCardSectionId(s.id) || ids.has(s.id)) return bad;
    if (s.hidden !== undefined && typeof s.hidden !== "boolean") return bad;
    ids.add(s.id);
    const hidden = s.hidden === true ? { hidden: true as const } : {};
    const before = storedSections.get(s.id);

    if (isReadyMadeKind(s.kind)) {
      if (kinds.has(s.kind) || (before && before.kind !== s.kind)) return bad;
      kinds.add(s.kind);
      sections.push({ id: s.id, kind: s.kind, ...hidden });
      continue;
    }
    if (s.kind === "presentation") {
      if (kinds.has(s.kind) || (before && before.kind !== s.kind)) return bad;
      kinds.add(s.kind);
      const fields: Partial<Record<PresentationField, LocalizedText>> = {};
      for (const f of PRESENTATION_FIELDS) {
        const max = f === "description" ? COMP_CARD_SECTION_LIMITS.descriptionChars : COMP_CARD_SECTION_LIMITS.listChars;
        const text = sentText(s[f], max, true);
        if (!text.ok) return text.error === "bad-input" ? bad : { ok: false, error: "too-long", section: index, field: f, locale: text.locale };
        if (Object.keys(text.text).length) fields[f] = text.text;
      }
      // English first (learners see it where their language is missing): at least one of the three.
      if (!PRESENTATION_FIELDS.some((f) => hasText(fields[f]?.en))) {
        return { ok: false, error: "english-missing", section: index, field: "presentation" };
      }
      sections.push({ id: s.id, kind: "presentation", ...fields, ...hidden });
      continue;
    }
    if (s.kind !== "own" || (before && before.kind !== "own") || !Array.isArray(s.questions)) return bad;

    const title = sentText(s.title, COMP_CARD_SECTION_LIMITS.titleChars, false);
    if (!title.ok) return title.error === "bad-input" ? bad : { ok: false, error: "too-long", section: index, field: "title", locale: title.locale };
    if (!hasText(title.text.en)) return { ok: false, error: "english-missing", section: index, field: "title" };
    const intro = sentText(s.intro, COMP_CARD_SECTION_LIMITS.introChars, true);
    if (!intro.ok) return intro.error === "bad-input" ? bad : { ok: false, error: "too-long", section: index, field: "intro", locale: intro.locale };

    if (s.questions.length === 0) return { ok: false, error: "no-questions", section: index };
    if (s.questions.length > COMP_CARD_SECTION_LIMITS.questions) return { ok: false, error: "too-many-questions", section: index };
    const questions: CardQuestion[] = [];
    for (const [qi, q] of s.questions.entries()) {
      if (!isRecord(q) || !isCardQuestionId(q.id) || questionIds.has(q.id) || !isQuestionType(q.type)) return bad;
      if (q.hidden !== undefined && typeof q.hidden !== "boolean") return bad;
      questionIds.add(q.id);
      const was = storedQuestion.get(q.id);
      if (was && was.section !== s.id) return bad;
      if (was && was.type !== q.type) return { ok: false, error: "type-changed", section: index, question: qi };
      const text = sentText(q.text, COMP_CARD_SECTION_LIMITS.questionChars, false);
      if (!text.ok) {
        return text.error === "bad-input"
          ? bad
          : { ok: false, error: "too-long", section: index, field: "question", question: qi, locale: text.locale };
      }
      if (!hasText(text.text.en)) return { ok: false, error: "english-missing", section: index, field: "question", question: qi };
      questions.push({ id: q.id, type: q.type, text: text.text, ...(q.hidden === true ? { hidden: true as const } : {}) });
    }
    sections.push({
      id: s.id,
      kind: "own",
      title: title.text,
      ...(Object.keys(intro.text).length ? { intro: intro.text } : {}),
      questions,
      ...hidden,
    });
  }

  // Every answered question stays, in its section.
  const kept = new Set<string>();
  for (const s of sections) if (s.kind === "own") for (const q of s.questions) kept.add(answerKey(s.id, q.id));
  const names: string[] = [];
  for (const key of answered) {
    if (kept.has(key)) continue;
    const [sectionId, questionId] = key.split("/");
    const section = storedSections.get(sectionId as CardSectionId);
    if (!section || section.kind !== "own") continue; // nothing stored to name: an old row, not the editor's doing
    const question = section.questions.find((q) => q.id === questionId);
    const name = sections.some((s) => s.id === sectionId)
      ? nameOf(question?.text, questionId)
      : nameOf(section.title, sectionId);
    if (!names.includes(name)) names.push(name);
  }
  if (names.length) return { ok: false, error: "answered-removed", names };

  return { ok: true, value: { v: 1, sections } };
}

/* ------------------------------------------------------------- languages --- */

/** Text in `locale`, else English, else the first language written; `lang` when it isn't `locale`. */
export function textIn(text: LocalizedText | undefined, locale: Locale): { text: string; lang?: Locale } {
  const t = text ?? {};
  const chosen = fallbackOrder(t, locale).find((k) => hasText(t[k as Locale])) as Locale | undefined;
  if (!chosen) return { text: "" };
  return chosen === locale ? { text: t[chosen]!.trim() } : { text: t[chosen]!.trim(), lang: chosen };
}

export interface ResolvedQuestion {
  id: CardQuestionId;
  type: QuestionType;
  text: string;
  lang?: Locale;
}
export type ResolvedCardSection =
  | { id: CardSectionId; kind: ReadyMadeKind }
  | {
      id: CardSectionId;
      kind: "own";
      title: string;
      titleLang?: Locale;
      intro?: string;
      introLang?: Locale;
      questions: ResolvedQuestion[];
    }
  | {
      id: CardSectionId;
      kind: "presentation";
      description?: string;
      descriptionLang?: Locale;
      competences: string[];
      competencesLang?: Locale;
      outcomes: string[];
      outcomesLang?: Locale;
    };

/** The course presentation in `locale`, each text falling back on its own; null when it says nothing. */
function resolvePresentation(s: PresentationSection, locale: Locale): Extract<ResolvedCardSection, { kind: "presentation" }> | null {
  const description = textIn(s.description, locale);
  const competences = textIn(s.competences, locale);
  const outcomes = textIn(s.outcomes, locale);
  const out = {
    id: s.id,
    kind: "presentation" as const,
    ...(description.text ? { description: description.text, ...(description.lang ? { descriptionLang: description.lang } : {}) } : {}),
    competences: listLines(competences.text),
    ...(competences.lang ? { competencesLang: competences.lang } : {}),
    outcomes: listLines(outcomes.text),
    ...(outcomes.lang ? { outcomesLang: outcomes.lang } : {}),
  };
  return out.description || out.competences.length || out.outcomes.length ? out : null;
}

/**
 * The sections a learner gets, in `locale` (the course's effective content
 * language): hidden sections and questions left out, a section of the
 * partners' own with no visible question left out too, and a course
 * presentation with no text.
 */
export function learnerSections(content: CourseCompCardContent, locale: Locale): ResolvedCardSection[] {
  const out: ResolvedCardSection[] = [];
  for (const s of content.sections) {
    if (s.hidden) continue;
    if (s.kind === "presentation") {
      const resolved = resolvePresentation(s, locale);
      if (resolved) out.push(resolved);
      continue;
    }
    if (s.kind !== "own") {
      out.push({ id: s.id, kind: s.kind });
      continue;
    }
    const questions = s.questions
      .filter((q) => !q.hidden)
      .map((q) => {
        const t = textIn(q.text, locale);
        return { id: q.id, type: q.type, text: t.text, ...(t.lang ? { lang: t.lang } : {}) };
      })
      .filter((q) => q.text);
    if (!questions.length) continue;
    const title = textIn(s.title, locale);
    const intro = textIn(s.intro, locale);
    out.push({
      id: s.id,
      kind: "own",
      title: title.text,
      ...(title.lang ? { titleLang: title.lang } : {}),
      ...(intro.text ? { intro: intro.text, ...(intro.lang ? { introLang: intro.lang } : {}) } : {}),
      questions,
    });
  }
  return out;
}

/* --------------------------------------------------------------- answers --- */

/** One stored answer: a text (short or long answer) or a value 1–5 (scale). */
export interface StoredCardAnswer {
  text: string;
  scale: number | null;
}

/** Most answers one save may carry: every question of every section. */
export const MAX_ANSWERS_PER_SAVE = COMP_CARD_SECTION_LIMITS.sections * COMP_CARD_SECTION_LIMITS.questions;

export type CardAnswerWrite =
  | { sectionId: CardSectionId; questionId: CardQuestionId; clear: true }
  | { sectionId: CardSectionId; questionId: CardQuestionId; clear?: false; text: string; scale: number | null };

export type ParsedCardAnswers =
  | { ok: true; writes: CardAnswerWrite[] }
  | { ok: false; error: "bad-input" }
  /** A question the learner can't answer now (hidden, removed, or never there). */
  | { ok: false; error: "gone"; key: string }
  | { ok: false; error: "too-long"; key: string };

const isScale = (v: unknown): v is 1 | 2 | 3 | 4 | 5 => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 5;

/**
 * A learner's save for one course: `{ "c-…/q-…": text | 1–5 | null }`,
 * only the answers that changed. Each must be a question the learner gets
 * now (learnerSections' rule, in any language) and of its type: a short
 * answer one line, a longer answer plain text, a scale 1–5. Blank text and
 * null clear the answer (its row goes). A text over COMP_CARD_TEXT_MAX is
 * refused only when it is longer than the stored one (D80: growth only).
 */
export function parseCardAnswers(
  input: unknown,
  content: CourseCompCardContent,
  stored: ReadonlyMap<string, StoredCardAnswer>
): ParsedCardAnswers {
  if (!isRecord(input)) return { ok: false, error: "bad-input" };
  const entries = Object.entries(input);
  if (entries.length > MAX_ANSWERS_PER_SAVE) return { ok: false, error: "bad-input" };
  const open = new Map<string, QuestionType>();
  for (const s of content.sections) {
    if (s.hidden || s.kind !== "own") continue;
    for (const q of s.questions) if (!q.hidden && Object.values(q.text).some(hasText)) open.set(answerKey(s.id, q.id), q.type);
  }
  const writes: CardAnswerWrite[] = [];
  for (const [key, value] of entries) {
    const [sectionId, questionId, extra] = key.split("/");
    if (extra !== undefined || !isCardSectionId(sectionId) || !isCardQuestionId(questionId)) return { ok: false, error: "bad-input" };
    const type = open.get(key);
    if (!type) return { ok: false, error: "gone", key };
    if (value === null) {
      writes.push({ sectionId, questionId, clear: true });
      continue;
    }
    if (type === "scale") {
      if (!isScale(value)) return { ok: false, error: "bad-input" };
      writes.push({ sectionId, questionId, text: "", scale: value });
      continue;
    }
    if (typeof value !== "string") return { ok: false, error: "bad-input" };
    const text = type === "short" ? cleanInlineText(value) : cleanPlainText(value);
    if (text.length > COMP_CARD_TEXT_MAX && text.length > (stored.get(key)?.text.length ?? 0)) {
      return { ok: false, error: "too-long", key };
    }
    writes.push(hasText(text) ? { sectionId, questionId, text, scale: null } : { sectionId, questionId, clear: true });
  }
  return { ok: true, writes };
}
