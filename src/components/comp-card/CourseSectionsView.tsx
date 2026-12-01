"use client";

import * as React from "react";
import { useLocale, useTranslations } from "next-intl";
import { LEARNER_ONLY_KINDS, shownSections, type CourseCard, type CourseCardSection } from "@/lib/comp-card-courses";
import type { EvidenceItem, QuizEvidence } from "@/lib/comp-card-evidence";

/**
 * D120: one course's ready-made sections, read only: what the learner
 * answered in the course's exercises. Shared by the learner's Comp Card,
 * its printed card and a facilitator's view of a shared card. The course's
 * text is marked with its language when it isn't the page's (WCAG 3.1.2);
 * the learner's own words aren't marked.
 */
export function ReadyMadeSection({
  section,
  courseLang,
  headingLevel = 3,
  onlyYouNote = false,
}: {
  section: Extract<CourseCardSection, { items: unknown[] }>;
  courseLang?: string;
  headingLevel?: 3 | 4;
  /** The learner's own card: say that only they see a learner-only section (D120). */
  onlyYouNote?: boolean;
}) {
  const t = useTranslations("compCard.courses");
  const Heading = headingLevel === 3 ? "h3" : "h4";
  return (
    <div>
      <Heading className="text-sm font-semibold">{t(`kind.${section.kind}`)}</Heading>
      {onlyYouNote && LEARNER_ONLY_KINDS.includes(section.kind) ? (
        <p className="text-xs text-[var(--muted-foreground)]">{t("onlyYou")}</p>
      ) : null}
      <ul className="mt-1.5 space-y-2">
        {section.kind === "quiz"
          ? (section.items as QuizEvidence[]).map((item, i) => (
              <li key={i} className="text-sm">
                <Where item={item} courseLang={courseLang} />
                {": "}
                {t("quizScore", { correct: item.correct, total: item.total })}
              </li>
            ))
          : (section.items as EvidenceItem[]).map((item, i) => (
              <li key={i} className="text-sm">
                <Where item={item} courseLang={courseLang} />
                <dl className="mt-1 space-y-1 pl-3 border-l border-[var(--border)]">
                  {item.lines.map((line, j) => (
                    <div key={j}>
                      <dt className="text-[var(--muted-foreground)]" lang={courseLang}>
                        {line.prompt}
                      </dt>
                      <dd className="whitespace-pre-wrap" lang={line.scale === undefined && section.kind !== "reflection" ? courseLang : undefined}>
                        {line.scale !== undefined ? t("ratingValue", { value: line.scale }) : line.answer}
                      </dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
      </ul>
    </div>
  );
}

/** Where an answer was given: the lesson, and the exercise's own title when it has one. */
function Where({ item, courseLang }: { item: { lesson: string; lessonLang?: string; title?: string }; courseLang?: string }) {
  return (
    <span className="font-medium">
      <span lang={item.lessonLang ?? courseLang}>{item.lesson}</span>
      {item.title ? (
        <>
          {" · "}
          <span lang={courseLang}>{item.title}</span>
        </>
      ) : null}
    </span>
  );
}

/**
 * The course presentation (D121): the course's description, its
 * competences and its key learning outcomes, as the partners wrote them.
 * The course's title heads the course's part of the card above it. Shared
 * by the learner's Comp Card, its printed card and a facilitator's view.
 */
export function PresentationView({
  section,
  courseLang,
  headingLevel = 3,
}: {
  section: Extract<CourseCardSection, { kind: "presentation" }>;
  courseLang?: string;
  headingLevel?: 3 | 4;
}) {
  const t = useTranslations("compCard.courses");
  const Heading = headingLevel === 3 ? "h3" : "h4";
  const Sub = headingLevel === 3 ? "h4" : "h5";
  const list = (label: string, items: string[], lang: string | undefined) =>
    items.length ? (
      <div>
        <Sub className="text-sm font-medium">{label}</Sub>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm" lang={lang ?? courseLang}>
          {items.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>
      </div>
    ) : null;
  return (
    <div className="space-y-2">
      <Heading className="text-sm font-semibold">{t("kind.presentation")}</Heading>
      {section.description ? (
        <p className="text-sm whitespace-pre-wrap" lang={section.descriptionLang ?? courseLang}>
          {section.description}
        </p>
      ) : null}
      {list(t("competences"), section.competences, section.competencesLang)}
      {list(t("outcomes"), section.outcomes, section.outcomesLang)}
    </div>
  );
}

/**
 * The partners' own sections, read only (the printed card, a facilitator's
 * view): each question with the learner's answer, or a dash.
 */
export function OwnSectionView({
  section,
  answers,
  courseLang,
  headingLevel = 3,
}: {
  section: Extract<CourseCardSection, { kind: "own" }>;
  answers: CourseCard["answers"];
  courseLang?: string;
  headingLevel?: 3 | 4;
}) {
  const t = useTranslations("compCard.courses");
  const Heading = headingLevel === 3 ? "h3" : "h4";
  return (
    <div>
      <Heading className="text-sm font-semibold" lang={section.titleLang ?? courseLang}>
        {section.title}
      </Heading>
      {section.intro ? (
        <p className="mt-0.5 text-sm text-[var(--muted-foreground)] whitespace-pre-wrap" lang={section.introLang ?? courseLang}>
          {section.intro}
        </p>
      ) : null}
      <dl className="mt-1.5 space-y-1.5">
        {section.questions.map((q) => {
          const a = answers[`${section.id}/${q.id}`];
          const value = q.type === "scale" ? (a?.scale ? t("ratingValue", { value: a.scale }) : null) : a?.text?.trim() ? a.text : null;
          return (
            <div key={q.id} className="text-sm">
              <dt className="text-[var(--muted-foreground)]" lang={q.lang ?? courseLang}>
                {q.text}
              </dt>
              <dd className="whitespace-pre-wrap">{value ?? "—"}</dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}

/** Every course's sections, read only: a facilitator's view and the printed card. */
export function CourseSectionsView({
  courses,
  includeQuiz,
  headingLevel = 3,
}: {
  courses: readonly CourseCard[];
  includeQuiz: boolean;
  headingLevel?: 3 | 4;
}) {
  const locale = useLocale();
  const CourseHeading = headingLevel === 3 ? "h3" : "h4";
  return (
    <div className="space-y-5">
      {courses.map((course) => {
        const courseLang = course.locale !== locale ? course.locale : undefined;
        const sections = shownSections(course, { quiz: includeQuiz });
        if (!sections.length) return null;
        return (
          <section key={course.slug} className="space-y-3">
            <CourseHeading className="text-base font-semibold" lang={courseLang}>
              {course.title}
            </CourseHeading>
            {sections.map((s) =>
              s.kind === "presentation" ? (
                <PresentationView key={s.id} section={s} courseLang={courseLang} headingLevel={4} />
              ) : s.kind === "own" ? (
                <OwnSectionView key={s.id} section={s} answers={course.answers} courseLang={courseLang} headingLevel={4} />
              ) : (
                <ReadyMadeSection key={s.id} section={s} courseLang={courseLang} headingLevel={4} />
              )
            )}
          </section>
        );
      })}
    </div>
  );
}
