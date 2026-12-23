"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp, Eye, EyeOff, Plus, RefreshCw, Save, Trash2, Undo2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  loadCompCardSources,
  loadCourseCompCardForEditor,
  saveCourseCompCard,
  type SaveCourseCompCardResult,
} from "@/app/actions/course-comp-card";
import {
  COMP_CARD_SECTION_LIMITS,
  PRESENTATION_FIELDS,
  READY_MADE_KINDS,
  QUESTION_TYPES,
  answerKey,
  isReadyMadeKind,
  newCardId,
  type CardQuestion,
  type CardSection,
  type CourseCompCardContent,
  type OwnSection,
  type PresentationField,
  type PresentationSection,
  type QuestionType,
  type ReadyMadeKind,
} from "@/lib/comp-card-sections";
import type { CourseSources } from "@/lib/comp-card-evidence";
import { sameStoredJson } from "@/lib/cms/stored-json";
import type { Locale } from "@/lib/cms/types";
import { useDirty } from "./dirty-registry";

const INPUT =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]";

/** Random digits for a new id, from the browser's crypto (the server checks the shape and that it is free). */
const random = (n: number) => {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] % n;
};

const move = <T,>(list: readonly T[], i: number, dir: -1 | 1): T[] => {
  const to = i + dir;
  if (to < 0 || to >= list.length) return [...list];
  const next = [...list];
  [next[i], next[to]] = [next[to], next[i]];
  return next;
};

type Loaded = { content: CourseCompCardContent; base: string | null; answered: ReadonlySet<string> };
type Adding = ReadyMadeKind | "own" | "presentation" | "";
type Status = "idle" | "saving" | "saved" | "error";

/**
 * D120: the "Comp Card" panel of a created course's page. Editors choose
 * what the course adds to its learners' Comp Cards: the course
 * presentation (D121: its description, competences and key learning
 * outcomes, added first), ready-made sections (filled in from each
 * learner's answers in the course) and sections of their own, with
 * questions; they reorder, hide and remove them. Texts are
 * written in the content language chosen on the page; English is needed.
 * The whole list is saved at once and is live when saved. A section or
 * question learners have answered can only be hidden. Keyed by language
 * (a switch discards unsaved edits, as for the references).
 *
 * D122: each ready-made section names the lessons and questions it draws
 * from, before it is added and after, as learners get them; read again
 * whenever the page's outline is (`outline`, a new object after each save).
 */
export function CourseCompCardEditor({
  slug,
  lang,
  outline,
  lessonLabel,
}: {
  slug: string;
  lang: Locale;
  /** The page's outline: a new one means a lesson may have changed. */
  outline?: unknown;
  /** A lesson's name as the page's lesson list has it, with its number. */
  lessonLabel: (id: string) => string;
}) {
  const t = useTranslations("courseManager.compCard");
  const tKind = useTranslations("compCard.courses.kind");
  const tLanguage = useTranslations("courseManager.languageName");
  const ids = React.useId();
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  const [loaded, setLoaded] = React.useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [sections, setSections] = React.useState<CardSection[]>([]);
  const [status, setStatus] = React.useState<Status>("idle");
  const [problem, setProblem] = React.useState<string | null>(null);
  const [conflict, setConflict] = React.useState(false);
  const [adding, setAdding] = React.useState<Adding>("");

  /** What is stored, opened afresh: nothing typed is kept. */
  const fetchStored = React.useCallback(
    () =>
      loadCourseCompCardForEditor(slug).then(
        (r) => {
          if (!r) {
            setLoadFailed(true);
            return;
          }
          setLoadFailed(false);
          setLoaded({ content: r.content, base: r.base, answered: new Set(r.answered) });
          setSections(r.content.sections);
          setConflict(false);
          setProblem(null);
        },
        () => setLoadFailed(true)
      ),
    [slug]
  );
  React.useEffect(() => {
    void fetchStored();
  }, [fetchStored]);
  // Null until read, or when it can't be: the panel then works without it.
  const [sources, setSources] = React.useState<CourseSources | null>(null);
  React.useEffect(() => {
    let cancelled = false;
    loadCompCardSources(slug, lang).then(
      (found) => {
        if (!cancelled) setSources(found);
      },
      () => {}
    );
    return () => {
      cancelled = true;
    };
  }, [slug, lang, outline]);
  const load = () => {
    setLoadFailed(false);
    void fetchStored();
  };

  const dirty = loaded !== null && !sameStoredJson({ v: 1, sections }, loaded.content);
  const reportDirty = useDirty("comp-card", t("heading"), true);
  React.useEffect(() => reportDirty(dirty), [dirty, reportDirty]);

  const savedQuestion = React.useMemo(() => {
    const ids = new Set<string>();
    for (const s of loaded?.content.sections ?? []) if (s.kind === "own") for (const q of s.questions) ids.add(q.id);
    return ids;
  }, [loaded]);
  const answeredSection = (s: CardSection) =>
    s.kind === "own" && [...(loaded?.answered ?? [])].some((k) => k.startsWith(`${s.id}/`));
  const answeredQuestion = (s: CardSection, q: CardQuestion) => loaded?.answered.has(answerKey(s.id, q.id)) ?? false;

  const edit = (next: CardSection[]) => {
    setSections(next);
    if (status !== "saving") setStatus("idle");
    setProblem(null);
  };
  const editOwn = (id: string, change: (s: OwnSection) => OwnSection) =>
    edit(sections.map((s) => (s.id === id && s.kind === "own" ? change(s) : s)));
  const editPresentation = (id: string, field: PresentationField, value: string) =>
    edit(sections.map((s) => (s.id === id && s.kind === "presentation" ? withText(s, field, value) : s)));
  const withText = <T extends object>(obj: T, key: keyof T, value: string): T => {
    const text = { ...((obj[key] as unknown as Record<string, string> | undefined) ?? {}) };
    if (value) text[lang] = value;
    else delete text[lang];
    return { ...obj, [key]: text };
  };
  const toggleHidden = <T extends { hidden?: true }>(x: T): T => {
    const { hidden, ...rest } = x;
    return (hidden ? rest : { ...rest, hidden: true }) as T;
  };

  const present = new Set(sections.map((s) => s.kind));
  const addable = READY_MADE_KINDS.filter((k) => !present.has(k));
  const full = sections.length >= COMP_CARD_SECTION_LIMITS.sections;
  const isAddingReadyMade = adding !== "" && isReadyMadeKind(adding) && sources !== null;

  const add = () => {
    if (!adding || full) return;
    const id = newCardId("c", random);
    edit(
      adding === "presentation"
        ? // The course presentation opens the course's part of the card.
          [{ id, kind: "presentation" }, ...sections]
        : [
            ...sections,
            adding === "own"
              ? { id, kind: "own", title: {}, questions: [{ id: newCardId("q", random), type: "long", text: {} }] }
              : { id, kind: adding },
          ]
    );
    setAdding("");
  };

  const explain = (r: Extract<SaveCourseCompCardResult, { ok: false }>): string => {
    const n = "section" in r ? r.section + 1 : 0;
    const field = "field" in r ? t(`field.${r.field}`) : "";
    switch (r.error) {
      case "too-many-sections":
        return t("errors.tooManySections", { max: COMP_CARD_SECTION_LIMITS.sections });
      case "too-many-questions":
        return t("errors.tooManyQuestions", { n, max: COMP_CARD_SECTION_LIMITS.questions });
      case "no-questions":
        return t("errors.noQuestions", { n });
      case "too-long":
        return t("errors.tooLong", { n, field, language: tLanguage(("locale" in r && r.locale) || "en") });
      case "english-missing":
        return t("errors.englishMissing", { n, field });
      case "answered-removed":
        return t("errors.answeredRemoved", { names: r.names.map((x) => `“${x}”`).join(", ") });
      case "type-changed":
        return t("errors.typeChanged");
      case "changed-elsewhere":
        return t("errors.changedElsewhere");
      case "forbidden":
        return t("errors.forbidden");
      default:
        return t("errors.generic");
    }
  };

  const save = async () => {
    if (!loaded || !dirty || status === "saving") return;
    setStatus("saving");
    setProblem(null);
    try {
      const r = await saveCourseCompCard(slug, { v: 1, sections }, loaded.base);
      if (r.ok) {
        setLoaded({ content: r.saved, base: r.base, answered: new Set(r.answered) });
        setSections(r.saved.sections);
        setStatus("saved");
      } else {
        setStatus("error");
        setConflict(r.error === "changed-elsewhere");
        setProblem(explain(r));
      }
    } catch {
      setStatus("error");
      setProblem(t("errors.generic"));
    }
  };

  const language = tLanguage(lang);
  const sectionName = (s: CardSection) =>
    s.kind === "own" ? s.title[lang] || s.title.en || t("untitled") : tKind(s.kind);
  const hasPresentation = present.has("presentation");
  /** A ready-made kind in the list, with the lesson it would be filled in from. */
  const optionLabel = (kind: ReadyMadeKind) => {
    const name = tKind(kind);
    if (!sources) return name;
    const lessons = [...new Set(sources[kind].map((x) => x.lessonId))];
    return lessons.length === 0
      ? t("sources.optionNone", { kind: name })
      : lessons.length === 1
        ? t("sources.optionOne", { kind: name, lesson: lessonLabel(lessons[0]) })
        : t("sources.optionMany", { kind: name, count: lessons.length });
  };

  return (
    <section aria-labelledby={`${ids}-h`} className="mt-6 rounded-xl border border-[var(--border)] p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={`${ids}-h`} ref={headingRef} tabIndex={-1} className="text-base font-semibold outline-none">
          {t("heading")}
        </h2>
        <Badge variant="muted" className="text-[10px]">
          {language}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-[var(--muted-foreground)]">{t("intro")}</p>
      <p className="mt-1 text-sm text-[var(--muted-foreground)]">{t("introKinds")}</p>
      {lang !== "en" ? <p className="mt-1 text-sm text-[var(--muted-foreground)]">{t("englishNote")}</p> : null}

      {loadFailed ? (
        <div className="mt-3">
          <p role="alert" className="text-sm font-medium text-[var(--danger)]">
            {t("errors.load")}
          </p>
          <Button type="button" size="sm" variant="outline" className="mt-2" onClick={load}>
            <RefreshCw className="h-4 w-4" aria-hidden />
            {t("retry")}
          </Button>
        </div>
      ) : !loaded ? (
        <p className="mt-3 text-sm text-[var(--muted-foreground)]">{t("loading")}</p>
      ) : (
        <>
          {sections.length === 0 ? <p className="mt-3 text-sm">{t("empty")}</p> : null}
          <ol className="mt-3 space-y-3">
            {sections.map((s, i) => {
              const answered = answeredSection(s);
              const name = sectionName(s);
              return (
                <li key={s.id} className="rounded-lg border border-[var(--border)] p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold" lang={s.kind === "own" && !s.title[lang] && s.title.en ? "en" : undefined}>
                      {i + 1}. {name}
                    </h3>
                    {isReadyMadeKind(s.kind) ? <Badge variant="muted" className="text-[10px]">{t("readyMade")}</Badge> : null}
                    {s.hidden ? <Badge variant="muted" className="text-[10px]">{t("hidden")}</Badge> : null}
                    <div className="ml-auto flex flex-wrap gap-1">
                      <IconButton label={t("moveUp")} name={name} disabled={i === 0} onClick={() => edit(move(sections, i, -1))}>
                        <ArrowUp className="h-4 w-4" aria-hidden />
                      </IconButton>
                      <IconButton label={t("moveDown")} name={name} disabled={i === sections.length - 1} onClick={() => edit(move(sections, i, 1))}>
                        <ArrowDown className="h-4 w-4" aria-hidden />
                      </IconButton>
                      <IconButton label={s.hidden ? t("show") : t("hide")} name={name} onClick={() => edit(sections.map((x) => (x.id === s.id ? toggleHidden(x) : x)))}>
                        {s.hidden ? <Eye className="h-4 w-4" aria-hidden /> : <EyeOff className="h-4 w-4" aria-hidden />}
                      </IconButton>
                      <IconButton label={t("remove")} name={name} disabled={answered} onClick={() => edit(sections.filter((x) => x.id !== s.id))}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </IconButton>
                    </div>
                  </div>
                  {isReadyMadeKind(s.kind) ? <p className="mt-1 text-sm text-[var(--muted-foreground)]">{t(`readyMadeNote.${s.kind}`)}</p> : null}
                  {isReadyMadeKind(s.kind) && sources ? (
                    <SectionSources kind={s.kind} sources={sources} lang={lang} lessonLabel={lessonLabel} />
                  ) : null}
                  {s.kind === "presentation" ? (
                    <PresentationFields section={s} lang={lang} onChange={(field, v) => editPresentation(s.id, field, v)} />
                  ) : null}
                  {answered ? <p className="mt-1 text-sm text-[var(--muted-foreground)]">{t("answeredNote")}</p> : null}
                  {s.kind === "own" ? (
                    <OwnSectionFields
                      section={s}
                      lang={lang}
                      savedQuestion={savedQuestion}
                      answered={(q) => answeredQuestion(s, q)}
                      onTitle={(v) => editOwn(s.id, (x) => withText(x, "title", v))}
                      onIntro={(v) => editOwn(s.id, (x) => withText(x, "intro", v))}
                      onQuestions={(questions) => editOwn(s.id, (x) => ({ ...x, questions }))}
                      withText={withText}
                      toggleHidden={toggleHidden}
                    />
                  ) : null}
                </li>
              );
            })}
          </ol>

          <div className="mt-4 flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor={`${ids}-add`} className="block text-sm font-medium mb-1">
                {t("addLabel")}
              </label>
              <select
                id={`${ids}-add`}
                value={adding}
                onChange={(e) => setAdding(e.target.value as Adding)}
                disabled={full}
                aria-describedby={isAddingReadyMade ? `${ids}-add-from` : undefined}
                className={`${INPUT} py-1.5`}
              >
                <option value="">{t("choose")}</option>
                {addable.length ? (
                  <optgroup label={t("sources.groupLessons")}>
                    {addable.map((k) => (
                      <option key={k} value={k}>
                        {optionLabel(k)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                <optgroup label={t("sources.groupWritten")}>
                  {hasPresentation ? null : <option value="presentation">{tKind("presentation")}</option>}
                  <option value="own">{t("addOwn")}</option>
                </optgroup>
              </select>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={add} aria-disabled={!adding || full || undefined}>
              <Plus className="h-4 w-4" aria-hidden />
              {t("add")}
            </Button>
            {full ? <p className="text-sm text-[var(--muted-foreground)]">{t("full", { max: COMP_CARD_SECTION_LIMITS.sections })}</p> : null}
          </div>
          {/* What the section chosen above would show, before it is added. */}
          {isAddingReadyMade ? (
            <div id={`${ids}-add-from`}>
              <SectionSources kind={adding} sources={sources} lang={lang} lessonLabel={lessonLabel} />
            </div>
          ) : null}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            {/* Its words wrap on a phone: in Greek they are wider than one. */}
            <Button
              type="button"
              size="sm"
              className="h-auto min-h-9 max-w-full whitespace-normal py-1.5 text-left"
              onClick={() => void save()}
              aria-disabled={!dirty || status === "saving" || undefined}
            >
              <Save className="h-4 w-4" aria-hidden />
              {status === "saving" ? t("saving") : t("save")}
            </Button>
            {dirty ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setSections(loaded.content.sections);
                  setStatus("idle");
                  setProblem(null);
                  headingRef.current?.focus();
                }}
              >
                <Undo2 className="h-4 w-4" aria-hidden />
                {t("discard")}
              </Button>
            ) : null}
            {conflict ? (
              <Button type="button" size="sm" variant="outline" onClick={load}>
                <RefreshCw className="h-4 w-4" aria-hidden />
                {t("loadTheirs")}
              </Button>
            ) : null}
            <p role="status" className="text-sm">
              {status === "saved" && !dirty ? t("saved") : dirty ? t("unsaved") : ""}
            </p>
          </div>
          {problem ? (
            <p role="alert" className="mt-2 text-sm font-medium text-[var(--danger)]">
              {problem}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

/**
 * Where a ready-made section's content comes from (D122): each lesson with
 * an exercise of its kind that learners get, and the exercise's questions,
 * or that there is none yet and why a draft doesn't count.
 */
function SectionSources({
  kind,
  sources,
  lang,
  lessonLabel,
}: {
  kind: ReadyMadeKind;
  sources: CourseSources;
  lang: Locale;
  lessonLabel: (id: string) => string;
}) {
  const t = useTranslations("courseManager.compCard.sources");
  const found = sources[kind];
  if (!found.length) return <p className="mt-2 text-sm font-medium">{t("none")}</p>;
  return (
    <div className="mt-2">
      <p className="text-sm font-medium">{t("heading")}</p>
      <ul className="mt-1 space-y-1">
        {found.map((x, i) => (
          <li key={i}>
            <details className="text-sm">
              <summary className="min-h-6 cursor-pointer">
                <span lang={lang}>
                  {lessonLabel(x.lessonId)}
                  {x.title ? `: ${x.title}` : ""}
                </span>{" "}
                <span className="text-[var(--muted-foreground)]">({t("count", { kind, count: x.questions.length })})</span>
              </summary>
              <ul lang={lang} className="ml-5 mt-1 list-disc space-y-0.5 text-[var(--muted-foreground)]">
                {x.questions.map((q, n) => (
                  <li key={n}>{q}</li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The course presentation's texts (D121), in the content language chosen
 * on the page: a description, and the competences and key learning
 * outcomes one per line. English shows as the placeholder in German and
 * Greek, where a missing text shows in English to learners.
 */
function PresentationFields({
  section,
  lang,
  onChange,
}: {
  section: PresentationSection;
  lang: Locale;
  onChange: (field: PresentationField, value: string) => void;
}) {
  const t = useTranslations("courseManager.compCard");
  const ids = React.useId();
  return (
    <div className="mt-3 space-y-3">
      <p className="text-sm text-[var(--muted-foreground)]">{t("presentationNote")}</p>
      {PRESENTATION_FIELDS.map((field) => (
        <div key={field}>
          <label htmlFor={`${ids}-${field}`} className="block text-sm font-medium mb-1">
            {t(`presentation.${field}`)}
          </label>
          {field !== "description" ? (
            <p id={`${ids}-${field}-hint`} className="mb-1 text-xs text-[var(--muted-foreground)]">
              {t("presentation.onePerLine")}
            </p>
          ) : null}
          <Textarea
            id={`${ids}-${field}`}
            lang={lang}
            rows={field === "description" ? 4 : 5}
            value={section[field]?.[lang] ?? ""}
            placeholder={lang !== "en" ? section[field]?.en : undefined}
            maxLength={(field === "description" ? COMP_CARD_SECTION_LIMITS.descriptionChars : COMP_CARD_SECTION_LIMITS.listChars) * 2}
            aria-describedby={field !== "description" ? `${ids}-${field}-hint` : undefined}
            onChange={(e) => onChange(field, e.target.value)}
          />
        </div>
      ))}
    </div>
  );
}

/** A small button named by what it does and to what. */
function IconButton({
  label,
  name,
  disabled,
  onClick,
  children,
}: {
  label: string;
  name: string;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && onClick()}
      className="inline-flex h-8 min-w-8 items-center justify-center rounded-md border border-[var(--border)] px-2 text-sm hover:bg-[var(--surface-muted)] aria-disabled:opacity-50"
    >
      {children}
      <span className="sr-only">
        {label}: {name}
      </span>
    </button>
  );
}

function OwnSectionFields({
  section,
  lang,
  savedQuestion,
  answered,
  onTitle,
  onIntro,
  onQuestions,
  withText,
  toggleHidden,
}: {
  section: OwnSection;
  lang: Locale;
  savedQuestion: ReadonlySet<string>;
  answered: (q: CardQuestion) => boolean;
  onTitle: (v: string) => void;
  onIntro: (v: string) => void;
  onQuestions: (q: CardQuestion[]) => void;
  withText: <T extends object>(obj: T, key: keyof T, value: string) => T;
  toggleHidden: <T extends { hidden?: true }>(x: T) => T;
}) {
  const t = useTranslations("courseManager.compCard");
  const ids = React.useId();
  const qs = section.questions;
  const full = qs.length >= COMP_CARD_SECTION_LIMITS.questions;
  return (
    <div className="mt-3 space-y-3">
      <div>
        <label htmlFor={`${ids}-title`} className="block text-sm font-medium mb-1">
          {t("titleLabel")}
        </label>
        <input
          id={`${ids}-title`}
          type="text"
          lang={lang}
          value={section.title[lang] ?? ""}
          placeholder={lang !== "en" ? section.title.en : undefined}
          maxLength={COMP_CARD_SECTION_LIMITS.titleChars * 2}
          onChange={(e) => onTitle(e.target.value)}
          className={INPUT}
        />
      </div>
      <div>
        <label htmlFor={`${ids}-intro`} className="block text-sm font-medium mb-1">
          {t("introLabel")}
        </label>
        <Textarea
          id={`${ids}-intro`}
          lang={lang}
          rows={2}
          value={section.intro?.[lang] ?? ""}
          placeholder={lang !== "en" ? section.intro?.en : undefined}
          onChange={(e) => onIntro(e.target.value)}
        />
      </div>
      <ol className="space-y-2">
        {qs.map((q, i) => {
          const locked = savedQuestion.has(q.id);
          const isAnswered = answered(q);
          const name = q.text[lang] || q.text.en || t("questionN", { n: i + 1 });
          return (
            <li key={q.id} className="rounded-md bg-[var(--surface-muted)] p-2">
              <div className="flex flex-wrap items-end gap-2">
                <div className="grow min-w-[12rem]">
                  <label htmlFor={`${ids}-${q.id}`} className="block text-sm font-medium mb-1">
                    {t("questionN", { n: i + 1 })}
                    {q.hidden ? ` (${t("hidden")})` : ""}
                  </label>
                  <input
                    id={`${ids}-${q.id}`}
                    type="text"
                    lang={lang}
                    value={q.text[lang] ?? ""}
                    placeholder={lang !== "en" ? q.text.en : undefined}
                    maxLength={COMP_CARD_SECTION_LIMITS.questionChars * 2}
                    onChange={(e) => onQuestions(qs.map((x) => (x.id === q.id ? withText(x, "text", e.target.value) : x)))}
                    className={INPUT}
                  />
                </div>
                <div>
                  <label htmlFor={`${ids}-${q.id}-type`} className="block text-sm font-medium mb-1">
                    {t("typeLabel")}
                  </label>
                  <select
                    id={`${ids}-${q.id}-type`}
                    value={q.type}
                    disabled={locked}
                    aria-describedby={locked ? `${ids}-${q.id}-locked` : undefined}
                    onChange={(e) => onQuestions(qs.map((x) => (x.id === q.id ? { ...x, type: e.target.value as QuestionType } : x)))}
                    className={`${INPUT} py-1.5`}
                  >
                    {QUESTION_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {t(`types.${type}`)}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex gap-1">
                  <IconButton label={t("moveUp")} name={name} disabled={i === 0} onClick={() => onQuestions(move(qs, i, -1))}>
                    <ArrowUp className="h-4 w-4" aria-hidden />
                  </IconButton>
                  <IconButton label={t("moveDown")} name={name} disabled={i === qs.length - 1} onClick={() => onQuestions(move(qs, i, 1))}>
                    <ArrowDown className="h-4 w-4" aria-hidden />
                  </IconButton>
                  <IconButton label={q.hidden ? t("show") : t("hide")} name={name} onClick={() => onQuestions(qs.map((x) => (x.id === q.id ? toggleHidden(x) : x)))}>
                    {q.hidden ? <Eye className="h-4 w-4" aria-hidden /> : <EyeOff className="h-4 w-4" aria-hidden />}
                  </IconButton>
                  <IconButton label={t("remove")} name={name} disabled={isAnswered || qs.length === 1} onClick={() => onQuestions(qs.filter((x) => x.id !== q.id))}>
                    <Trash2 className="h-4 w-4" aria-hidden />
                  </IconButton>
                </div>
              </div>
              {locked ? (
                <p id={`${ids}-${q.id}-locked`} className="mt-1 text-xs text-[var(--muted-foreground)]">
                  {isAnswered ? t("answeredNote") : t("typeLocked")}
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-disabled={full || undefined}
        onClick={() => !full && onQuestions([...qs, { id: newCardId("q", random), type: "long", text: {} }])}
      >
        <Plus className="h-4 w-4" aria-hidden />
        {t("addQuestion")}
      </Button>
    </div>
  );
}
