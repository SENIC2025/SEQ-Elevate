"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { saveCourseCardAnswers } from "@/app/actions/learner";
import { shownSections, type CourseCard, type CourseCardSection } from "@/lib/comp-card-courses";
import { answerKey } from "@/lib/comp-card-sections";
import { COMP_CARD_TEXT_MAX } from "@/lib/comp-card-visibility";
import { cn } from "@/lib/utils";
import { PresentationView, ReadyMadeSection } from "./CourseSectionsView";

/** An answer as the form holds it: text, a value 1–5, or none. */
type Value = string | number | null;

const INPUT =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-base text-[var(--foreground)] focus:outline-none focus:ring-2 focus:ring-[var(--ring)]";

/** The stored answers as the form starts from them. */
function valuesOf(course: CourseCard): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const s of course.sections) {
    if (s.kind !== "own") continue;
    for (const q of s.questions) {
      const a = course.answers[answerKey(s.id, q.id)];
      out[answerKey(s.id, q.id)] = q.type === "scale" ? (a?.scale ?? null) : (a?.text ?? "");
    }
  }
  return out;
}

const same = (a: Value, b: Value) => (a ?? "") === (b ?? "");

/** What changed since the last save: blank text goes as null (the answer is cleared). */
export function changedAnswers(saved: Record<string, Value>, draft: Record<string, Value>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [key, value] of Object.entries(draft)) {
    if (same(value, saved[key] ?? null)) continue;
    out[key] = typeof value === "string" && !value.trim() ? null : value;
  }
  return out;
}

/**
 * D120: the course part of the learner's Comp Card. For every course they
 * started whose sections include a visible one: the course presentation
 * (D121), the ready-made sections (what they answered in the course, read
 * only) and the course's own questions, which they answer here and save
 * per course. A tick decides
 * whether quiz scores go on the printed card (D114 Q11); it isn't stored.
 * Unsaved answers are named by the save button, and leaving the page asks.
 */
export function CourseSections({
  courses,
  forUser,
  includeQuiz,
  onIncludeQuiz,
  onSaved,
}: {
  courses: readonly CourseCard[];
  /** The signed-in learner's id, as the server read it for the page (isLearner). */
  forUser: string;
  includeQuiz: boolean;
  onIncludeQuiz: (include: boolean) => void;
  /** A course's answers as now saved, for the printed card. */
  onSaved: (slug: string, answers: CourseCard["answers"]) => void;
}) {
  const t = useTranslations("compCard.courses");
  const hasQuiz = courses.some((c) => c.sections.some((s) => s.kind === "quiz" && s.items.length > 0));
  const [dirty, setDirty] = React.useState<Record<string, boolean>>({});
  const anyDirty = Object.values(dirty).some(Boolean);

  React.useEffect(() => {
    if (!anyDirty) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [anyDirty]);

  if (!courses.length) return null;
  return (
    <section aria-labelledby="comp-card-courses" className="space-y-6">
      <div>
        <h2 id="comp-card-courses" className="text-lg font-semibold">
          {t("heading")}
        </h2>
        <p className="text-sm text-[var(--muted-foreground)] mt-0.5">{t("intro")}</p>
      </div>
      {hasQuiz ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={includeQuiz} onChange={(e) => onIncludeQuiz(e.target.checked)} className="h-4 w-4" />
          {t("includeQuiz")}
        </label>
      ) : null}
      {courses.map((course) => (
        <CourseBlock
          key={course.slug}
          course={course}
          forUser={forUser}
          onDirty={(d) => setDirty((all) => (all[course.slug] === d ? all : { ...all, [course.slug]: d }))}
          onSaved={(answers) => onSaved(course.slug, answers)}
        />
      ))}
    </section>
  );
}

type Status = { kind: "idle" | "saving" | "saved" } | { kind: "error"; message: string };

function CourseBlock({
  course,
  forUser,
  onDirty,
  onSaved,
}: {
  course: CourseCard;
  forUser: string;
  onDirty: (dirty: boolean) => void;
  onSaved: (answers: CourseCard["answers"]) => void;
}) {
  const t = useTranslations("compCard.courses");
  const locale = useLocale();
  const courseLang = course.locale !== locale ? course.locale : undefined;
  const [saved, setSaved] = React.useState(() => valuesOf(course));
  const [draft, setDraft] = React.useState(saved);
  const [status, setStatus] = React.useState<Status>({ kind: "idle" });
  const changed = changedAnswers(saved, draft);
  const isDirty = Object.keys(changed).length > 0;
  const tooLong = Object.values(draft).some((v) => typeof v === "string" && v.length > COMP_CARD_TEXT_MAX);
  const sections = shownSections(course, { quiz: true });
  const own = sections.filter((s): s is Extract<CourseCardSection, { kind: "own" }> => s.kind === "own");

  React.useEffect(() => onDirty(isDirty), [isDirty, onDirty]);

  const save = async () => {
    if (!isDirty || tooLong || status.kind === "saving") return;
    setStatus({ kind: "saving" });
    const sent = draft;
    try {
      const result = await saveCourseCardAnswers(course.slug, changed, forUser);
      if (result.ok) {
        setSaved(sent);
        setStatus({ kind: "saved" });
        const answers: CourseCard["answers"] = {};
        for (const [key, value] of Object.entries(sent)) {
          if (typeof value === "number") answers[key] = { text: "", scale: value };
          else if (typeof value === "string" && value.trim()) answers[key] = { text: value, scale: null };
        }
        onSaved(answers);
      } else {
        setStatus({
          kind: "error",
          message:
            result.error === "gone"
              ? t("gone")
              : result.error === "too-long"
                ? t("tooLong", { max: COMP_CARD_TEXT_MAX })
                : result.error === "profile-incomplete"
                  ? t("profileIncomplete")
                  : t("failed"),
        });
      }
    } catch {
      setStatus({ kind: "error", message: t("failed") });
    }
  };

  if (!sections.length) return null;
  return (
    <div className="rounded-lg border border-[var(--border)] p-4 space-y-4">
      <h3 className="text-base font-semibold" lang={courseLang}>
        {course.title}
      </h3>
      {sections.map((s) =>
        s.kind === "own" ? null : s.kind === "presentation" ? (
          <PresentationView key={s.id} section={s} courseLang={courseLang} headingLevel={4} />
        ) : (
          <ReadyMadeSection key={s.id} section={s} courseLang={courseLang} headingLevel={4} onlyYouNote />
        )
      )}
      {own.map((s) => (
        <fieldset key={s.id} className="space-y-3">
          <legend className="text-sm font-semibold" lang={s.titleLang ?? courseLang}>
            {s.title}
          </legend>
          {s.intro ? (
            <p className="text-sm text-[var(--muted-foreground)] whitespace-pre-wrap" lang={s.introLang ?? courseLang}>
              {s.intro}
            </p>
          ) : null}
          {s.questions.map((q) => {
            const key = answerKey(s.id, q.id);
            const id = `card-${course.slug}-${s.id}-${q.id}`;
            const value = draft[key] ?? (q.type === "scale" ? null : "");
            const set = (v: Value) => {
              setDraft((d) => ({ ...d, [key]: v }));
              if (status.kind !== "saving") setStatus({ kind: "idle" });
            };
            const long = typeof value === "string" && value.length > COMP_CARD_TEXT_MAX;
            if (q.type === "scale") {
              return (
                <div key={q.id}>
                  <p id={`${id}-label`} className="text-sm font-medium mb-1.5" lang={q.lang ?? courseLang}>
                    {q.text}
                  </p>
                  <div role="group" aria-labelledby={`${id}-label`} aria-describedby={`${id}-scale`} className="flex flex-wrap gap-1.5">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button
                        key={n}
                        type="button"
                        aria-pressed={value === n}
                        onClick={() => set(value === n ? null : n)}
                        className={cn(
                          "rounded-md border px-3 py-2 text-sm min-w-[3rem]",
                          value === n
                            ? "border-[var(--primary-hover)] bg-[var(--primary)] text-[var(--primary-foreground)] font-medium"
                            : "border-[var(--border)] hover:bg-[var(--surface-muted)]"
                        )}
                      >
                        {n}
                      </button>
                    ))}
                  </div>
                  <p id={`${id}-scale`} className="text-xs text-[var(--muted-foreground)] mt-1">
                    {t("scaleHint")}
                  </p>
                </div>
              );
            }
            return (
              <div key={q.id}>
                <label htmlFor={id} className="block text-sm font-medium mb-1.5" lang={q.lang ?? courseLang}>
                  {q.text}
                </label>
                {q.type === "short" ? (
                  <input
                    id={id}
                    type="text"
                    value={String(value ?? "")}
                    onChange={(e) => set(e.target.value)}
                    aria-invalid={long || undefined}
                    aria-describedby={long ? `${id}-length` : undefined}
                    className={INPUT}
                  />
                ) : (
                  <Textarea
                    id={id}
                    rows={3}
                    value={String(value ?? "")}
                    onChange={(e) => set(e.target.value)}
                    aria-invalid={long || undefined}
                    aria-describedby={long ? `${id}-length` : undefined}
                  />
                )}
                {long ? (
                  <p id={`${id}-length`} className="mt-1 text-sm font-medium text-[var(--danger)]">
                    {t("tooLong", { max: COMP_CARD_TEXT_MAX })}
                  </p>
                ) : null}
              </div>
            );
          })}
        </fieldset>
      ))}
      {own.length ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" size="sm" onClick={() => void save()} aria-disabled={!isDirty || tooLong || status.kind === "saving" || undefined}>
            <Save className="h-4 w-4" aria-hidden />
            {status.kind === "saving" ? t("saving") : t("save")}
          </Button>
          <p role="status" className="text-sm">
            {status.kind === "saved" && !isDirty ? t("saved") : isDirty ? t("unsaved") : ""}
          </p>
          {status.kind === "error" ? (
            <p role="alert" className="text-sm font-medium text-[var(--danger)] w-full">
              {status.message}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
