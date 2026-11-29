"use client";

import { Fragment, useEffect, useId, useRef, useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import type { FacilitatorLearner } from "@/lib/server-queries";
import type { CompCardField } from "@/lib/comp-card-visibility";
import { saveObservation, recordValidation, loadSharedCourseCards } from "@/app/actions/facilitator";
import type { CourseCard } from "@/lib/comp-card-courses";
import { CourseSectionsView } from "@/components/comp-card/CourseSectionsView";
import {
  NOTHING_SAVED,
  saveFacilitatorEntry,
  type FacilitatorSaved,
  type FacilitatorSaveFailure,
} from "@/lib/facilitator-save";
import { FACILITATOR_TEXT_MAX } from "@/lib/facilitator-access";
import { Link } from "@/i18n/navigation";
import { SKILL_CLUSTERS, STAGES, type SkillCluster } from "@/data/course";
import { isLegacySectionId } from "@/lib/cms/sections/contract";
import { Named } from "@/components/course-manager/lesson-list/Named";
import {
  Users,
  CheckCircle2,
  AlertCircle,
  MessageSquare,
  ArrowLeft,
  MapPin,
  Clock,
  Activity,
  BarChart3,
} from "lucide-react";

function formatDuration(seconds: number): string {
  if (seconds <= 0) return "0m";
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

function relativeTime(iso: string, locale: string): string {
  const diffMin = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (Math.abs(diffMin) < 60) return rtf.format(-diffMin, "minute");
  const diffHr = Math.round(diffMin / 60);
  if (Math.abs(diffHr) < 24) return rtf.format(-diffHr, "hour");
  return rtf.format(-Math.round(diffHr / 24), "day");
}

/** A day, in milliseconds: the window of "Active in the last 24h". */
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Learners active in the 24 hours up to `now`: the last time they did
 * something in a course (lastActiveAt — the "Last active" of their activity
 * panel) is at most a day old. A time after `now` (a database clock ahead
 * of the server's) counts as active too. Release 1 counted everyone with
 * any progress at all, however long ago, under the same label.
 */
function activeInLastDay(learners: readonly FacilitatorLearner[], now: number): number {
  return learners.filter((l) => {
    const at = l.lastActiveAt ? Date.parse(l.lastActiveAt) : NaN;
    return now - at <= DAY_MS;
  }).length;
}

/** Facilitator workspace backed by real DB learners (staff view). */
export function RealFacilitatorView({
  learners,
  now,
  organisation = null,
}: {
  learners: FacilitatorLearner[];
  /**
   * The viewer's organisation when they see only its learners (partner
   * staff), for the empty list's wording; null for the whole project.
   */
  organisation?: string | null;
  /**
   * The server's time when it read the learners (ms), which "Active in the
   * last 24h" counts back from: the same figure in the page as sent and
   * once it runs, whatever the browser's clock says.
   */
  now: number;
}) {
  const t = useTranslations("facilitator");
  const tCommon = useTranslations("common");
  const tCard = useTranslations("compCard");
  const tAccounts = useTranslations("accounts");
  const tSkill = useTranslations("skillClusters");
  const ids = useId();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [observation, setObservation] = useState("");
  const [validated, setValidated] = useState(false);
  // The skill area a validation is for: it starts on the one of the
  // learner's current course, or on none when that names none. A note on
  // its own has none, so it's asked for only with "Validate this evidence".
  const [skill, setSkill] = useState<SkillCluster | "">("");
  // The skill area of the validation saved last for this learner. A saved
  // validation can't be changed here: saving again adds another one, which
  // the screen says before it's done.
  const [savedFor, setSavedFor] = useState<SkillCluster | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // What the server already has of this note and validation, so a Save
  // tried again sends only the rest (facilitator-save.ts).
  const [done, setDone] = useState<FacilitatorSaved>(NOTHING_SAVED);
  const [failure, setFailure] = useState<FacilitatorSaveFailure>(null);

  // The keyboard focus follows the view (WCAG 2.4.3): the button pressed
  // goes with the view it was in, so opening a learner moves the focus to
  // the detail's heading, and Back returns it to that learner's "Open
  // learner" (`backTo`), rather than leaving it on the page's body.
  const heading = useRef<HTMLHeadingElement>(null);
  const openButtons = useRef(new Map<string, HTMLButtonElement>());
  const backTo = useRef<string | null>(null);
  useEffect(() => {
    if (selectedId) {
      heading.current?.focus();
    } else if (backTo.current) {
      openButtons.current.get(backTo.current)?.focus();
      backTo.current = null;
    }
  }, [selectedId]);

  const active = activeInLastDay(learners, now);
  // The Comp Cards shared with this viewer's organisation: the server sends
  // no other (compCard is null for the rest).
  const cards = learners.filter((l) => l.compCard).length;
  const attention = learners.filter((l) => l.needsAttention).length;
  const completedCount = learners.filter((l) => l.completed).length;
  const cohortPct = learners.length
    ? Math.round(
        learners.reduce((a, l) => a + l.progressPct, 0) / learners.length
      )
    : 0;
  const selected = learners.find((l) => l.id === selectedId) ?? null;

  // The server refuses a note or validation about someone who isn't a
  // learner of the project (any more), and a save can fail on the way: say
  // which, rather than showing "Saved" for something that wasn't. A note
  // that got through isn't sent again when the validation after it failed.
  async function handleSave() {
    if (!selected) return;
    if (validated && !skill) return;
    const learnerId = selected.id;
    const cluster = skill;
    setSaving(true);
    setFailure(null);
    const result = await saveFacilitatorEntry(
      { note: observation, validate: validated, done },
      {
        saveObservation: (note) => saveObservation(learnerId, note),
        recordValidation: (evidence) =>
          recordValidation(learnerId, cluster, evidence),
      }
    );
    if (result.done.validation && !done.validation && cluster) setSavedFor(cluster);
    setDone(result.done);
    setFailure(result.failure);
    setSaved(!result.failure);
    setSaving(false);
  }

  /** The note or the checkbox changed: what's shown is no longer saved. */
  function edited(part: keyof FacilitatorSaved) {
    setDone((d) => ({ ...d, [part]: false }));
    setSaved(false);
    setFailure(null);
  }

  // ---- Detail view ----
  if (selected) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-8">
        <button
          type="button"
          onClick={() => {
            backTo.current = selected.id;
            setSelectedId(null);
            setObservation("");
            setValidated(false);
            setSkill("");
            setSavedFor(null);
            setSaved(false);
            setDone(NOTHING_SAVED);
            setFailure(null);
          }}
          className="inline-flex items-center gap-1 text-sm text-[var(--muted-foreground)] hover:text-[var(--foreground)] mb-3"
        >
          <ArrowLeft className="h-4 w-4" />
          {tCommon("back")}
        </button>

        <Card>
          <CardContent className="p-6 sm:p-8">
            <div className="flex items-center justify-between gap-2 mb-3">
              {/* A learner without a name is headed by their email, one long
                  word: it wraps rather than widening the page. */}
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wider text-[var(--muted-foreground)] font-semibold">
                  {t("viewLearner")}
                </p>
                <h2 ref={heading} tabIndex={-1} className="text-2xl font-bold wrap-anywhere">
                  {selected.name}
                </h2>
                <p className="text-sm text-[var(--muted-foreground)] mt-0.5 wrap-anywhere">
                  {selected.email}
                </p>
                <LearnerLabels learner={selected} className="mt-1.5" />
              </div>
              <Badge variant="primary">{selected.progressPct}%</Badge>
            </div>

            <Progress value={selected.progressPct} className="mb-4" />

            <ActivityPanel learner={selected} />

            <h3 className="text-sm font-semibold mb-3">{tCard("title")}</h3>

            <CompCardPanel card={selected.compCard} learnerId={selected.id} />

            {/* Observation */}
            <div className="mt-6 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-4">
              <p className="text-sm font-medium mb-1.5 flex items-center gap-1.5">
                <MessageSquare className="h-4 w-4" />
                {t("observationTitle")}
              </p>
              <Textarea
                value={observation}
                onChange={(e) => {
                  setObservation(e.target.value);
                  edited("note");
                }}
                placeholder={t("observationPlaceholder")}
                maxLength={FACILITATOR_TEXT_MAX}
                rows={2}
              />
            </div>

            {/* Validate */}
            <div className="mt-4 rounded-lg border border-[var(--border)] p-4">
              <label className="flex items-start gap-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={validated}
                  onChange={(e) => {
                    setValidated(e.target.checked);
                    edited("validation");
                  }}
                  className="mt-1 h-4 w-4 accent-[var(--accent)]"
                />
                <div>
                  <p className="text-sm font-medium">{t("validateLabel")}</p>
                  <p className="text-xs text-[var(--muted-foreground)] mt-0.5">
                    {t("validateHint")}
                  </p>
                </div>
              </label>
              {validated ? (
                <div className="mt-3 pl-7">
                  <label
                    htmlFor={`${ids}-skill`}
                    className="block mb-1 text-xs font-medium text-[var(--muted-foreground)]"
                  >
                    {t("skillArea")}
                  </label>
                  <select
                    id={`${ids}-skill`}
                    value={skill}
                    onChange={(e) => {
                      setSkill(e.target.value as SkillCluster | "");
                      edited("validation");
                    }}
                    aria-describedby={`${ids}-skill-hint ${ids}-skill-again`}
                    className="w-full max-w-sm rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--foreground)]"
                  >
                    {skill === "" ? (
                      <option value="">{t("skillAreaChoose")}</option>
                    ) : null}
                    {SKILL_CLUSTERS.map((c) => (
                      <option key={c} value={c}>
                        {tSkill(c)}
                      </option>
                    ))}
                  </select>
                  <p
                    id={`${ids}-skill-hint`}
                    className="mt-1 text-xs text-[var(--muted-foreground)]"
                  >
                    <SkillAreaHint learner={selected} />
                  </p>
                  {/* Saving again after a validation was saved adds a
                      second one; it doesn't correct the first. */}
                  <p
                    id={`${ids}-skill-again`}
                    role="status"
                    className="mt-1 text-xs font-medium text-[var(--foreground)] empty:hidden"
                  >
                    {savedFor && !done.validation
                      ? t("skillAreaAgain", { saved: tSkill(savedFor) })
                      : null}
                  </p>
                </div>
              ) : null}
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
              <p
                role="alert"
                className="text-sm text-[var(--danger)] empty:hidden"
              >
                {failure === "refused"
                  ? tAccounts("facilitatorNotSaved")
                  : failure === "error"
                    ? tAccounts("facilitatorSaveError")
                    : null}
                {failure && done.note && validated && !done.validation
                  ? ` ${tAccounts("facilitatorNoteKept")}`
                  : null}
              </p>
              {saved ? (
                <span className="text-sm text-[var(--success)] inline-flex items-center gap-1">
                  <CheckCircle2 className="h-4 w-4" />
                  {tCard("saved")}
                </span>
              ) : null}
              <Button
                size="md"
                disabled={
                  (!observation.trim() && !validated) ||
                  (validated && !skill) ||
                  saving
                }
                onClick={handleSave}
              >
                {tCommon("save")}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // ---- List view ----
  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
          {t("title")}
        </h1>
        <Link
          href="/analytics"
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm font-medium text-[var(--accent)] hover:bg-[var(--surface-muted)]"
        >
          <BarChart3 className="h-4 w-4" />
          {t("statisticsLink")}
        </Link>
      </div>

      {/* Cohort completion bar */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <div className="flex items-baseline justify-between gap-2 mb-2">
            <p className="text-sm font-semibold">{t("cohortCompletion")}</p>
            <p className="text-xl font-bold text-[var(--accent)] tabular-nums">
              {cohortPct}%
            </p>
          </div>
          <Progress value={cohortPct} label={`${cohortPct}%`} />
          <p className="mt-2 text-xs text-[var(--muted-foreground)]">
            {t("completedOf", {
              done: completedCount,
              total: learners.length,
            })}
          </p>
        </CardContent>
      </Card>

      <div className="mt-6 grid sm:grid-cols-3 gap-4">
        <StatCard
          icon={<Users className="h-5 w-5" />}
          label={t("activeNow")}
          value={`${active}/${learners.length}`}
          tone="primary"
        />
        <StatCard
          icon={<CheckCircle2 className="h-5 w-5" />}
          label={t("compCardSubmissions")}
          value={`${cards}/${learners.length}`}
          tone="success"
        />
        <StatCard
          icon={<AlertCircle className="h-5 w-5" />}
          label={t("needsAttention")}
          value={String(attention)}
          tone="accent"
        />
      </div>

      <h2 className="mt-8 mb-3 text-lg font-semibold">{t("learnersLabel")}</h2>
      <Card>
        <CardContent className="p-0">
          {learners.length === 0 ? (
            <p className="p-6 text-sm text-[var(--muted-foreground)]">
              {organisation ? t("emptyOrganisation", { organisation }) : t("noLearners")}
            </p>
          ) : (
            <ul className="divide-y divide-[var(--border)]">
              {learners.map((l) => (
                <li
                  key={l.id}
                  // Wraps on a narrow phone: the button moves under the
                  // learner rather than pushing the page sideways (WCAG
                  // 1.4.10; "Lernende:n öffnen" is long).
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 p-4 hover:bg-[var(--surface-muted)] transition-colors"
                >
                  <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)]/10 text-[var(--accent)] font-semibold text-sm">
                    {l.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="flex-1 basis-40 min-w-0">
                    <p className="font-medium text-sm truncate">{l.name}</p>
                    <LearnerLabels learner={l} className="mt-1" />
                    <div className="mt-1 flex items-center gap-3">
                      <Progress value={l.progressPct} className="max-w-xs" />
                      <span className="text-xs text-[var(--muted-foreground)] whitespace-nowrap">
                        {l.progressPct}%
                      </span>
                    </div>
                  </div>
                  {l.needsAttention ? (
                    <Badge variant="accent" className="text-[10px]">
                      <AlertCircle className="h-3 w-3" />
                      {t("needsAttention")}
                    </Badge>
                  ) : l.completed ? (
                    <Badge variant="success" className="text-[10px]">
                      <CheckCircle2 className="h-3 w-3" />
                      {t("completedAll")}
                    </Badge>
                  ) : null}
                  <Button
                    ref={(button) => {
                      if (button) openButtons.current.set(l.id, button);
                      else openButtons.current.delete(l.id);
                    }}
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelectedId(l.id);
                      setSkill(l.currentCluster ?? "");
                    }}
                  >
                    {t("viewLearner")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function StatCard({
  icon,
  label,
  value,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone: "primary" | "success" | "accent";
}) {
  const toneStyles = {
    primary: "bg-[var(--primary)]/10 text-[var(--primary)] border-[var(--primary)]/20",
    success: "bg-[var(--success)]/10 text-[var(--success)] border-[var(--success)]/20",
    accent: "bg-[var(--accent)]/10 text-[var(--accent)] border-[var(--accent)]/20",
  }[tone];
  return (
    <Card>
      <CardContent className="p-5 flex items-center gap-4">
        <div
          className={`flex h-11 w-11 items-center justify-center rounded-lg border ${toneStyles}`}
        >
          {icon}
        </div>
        <div>
          <p className="text-xs text-[var(--muted-foreground)] uppercase tracking-wider font-semibold">
            {label}
          </p>
          <p className="text-2xl font-bold">{value}</p>
        </div>
      </CardContent>
    </Card>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-[var(--border)] p-3">
      <p className="text-xs uppercase tracking-wider text-[var(--muted-foreground)] font-semibold mb-1">
        {label}
      </p>
      <p className="text-sm whitespace-pre-wrap">{children}</p>
    </div>
  );
}

/** The Comp Card's text fields, in the card's order, with their labels' keys. */
const CARD_FIELDS: readonly [CompCardField, `field${Capitalize<CompCardField>}`][] = [
  ["wentWell", "fieldWentWell"],
  ["difficult", "fieldDifficult"],
  ["improve", "fieldImprove"],
  ["behaviour", "fieldBehaviour"],
];

/**
 * A learner's Comp Card as it reached this viewer: only what the learner
 * shared with the viewer's organisation leaves the server
 * (compCardForViewer, D80, D81), without the empty fields and those the
 * card's template hides; null when nothing is shared with the viewer. A
 * shared card with nothing on it says so. The scenario choice is progress,
 * in the Activity panel (D82).
 * (Exported for its tests.)
 */
/**
 * Where the validation's skill area starts: the learner's current course,
 * named in the language its title is written in (WCAG 3.1.2), or none.
 */
export function SkillAreaHint({ learner }: { learner: FacilitatorLearner }) {
  const t = useTranslations("facilitator");
  return (
    <>
      {learner.currentCluster ? (
        <Named
          format={(course) => t("skillAreaFromCourse", { course })}
          name={learner.currentCourse ?? ""}
          lang={learner.currentCourseLang}
        />
      ) : (
        t("skillAreaNone")
      )}{" "}
      {t("skillAreaFixed")}
    </>
  );
}

export function CompCardPanel({ card, learnerId }: { card: FacilitatorLearner["compCard"]; learnerId?: string }) {
  const t = useTranslations("facilitator");
  const tCard = useTranslations("compCard");
  if (!card) {
    return <p className="text-sm text-[var(--muted-foreground)]">{t("notShared")}</p>;
  }
  const fields = CARD_FIELDS.filter(([field]) => card.fields[field]);
  // Shared, and counted as shared, with nothing on it yet: said in words.
  const journal =
    !fields.length && !card.confidence ? <p className="text-sm text-[var(--muted-foreground)]">{t("sharedEmpty")}</p> : null;
  return (
    <div className="space-y-3">
      {journal}
      {fields.map(([field, label]) => (
        <Row key={field} label={tCard(label)}>
          {card.fields[field]}
        </Row>
      ))}
      {card.confidence ? (
        <Row label={tCard("fieldConfidence")}>
          {`${card.confidence}/5 — ${tCard(`confidenceLabels.${card.confidence}`)}`}
        </Row>
      ) : null}
      {learnerId ? <SharedCourseSections key={learnerId} learnerId={learnerId} /> : null}
    </div>
  );
}

/**
 * D120: the course sections of the shared card, asked for when the panel
 * opens (loadSharedCourseCards: only what is shared with the viewer). Quiz
 * scores included: facilitators see quiz results whatever the learner
 * chooses (the sharing text's "always" list).
 */
function SharedCourseSections({ learnerId }: { learnerId: string }) {
  const t = useTranslations("facilitator.courseSections");
  const locale = useLocale();
  const [state, setState] = useState<
    { kind: "loading" } | { kind: "failed" } | { kind: "journal-only" } | { kind: "cards"; cards: CourseCard[] }
  >({ kind: "loading" });
  useEffect(() => {
    let live = true;
    loadSharedCourseCards(learnerId, locale)
      .then((r) => {
        if (!live) return;
        setState(r === null ? { kind: "failed" } : r === "journal-only" ? { kind: "journal-only" } : { kind: "cards", cards: r.cards });
      })
      .catch(() => live && setState({ kind: "failed" }));
    return () => {
      live = false;
    };
  }, [learnerId, locale]);

  if (state.kind === "loading") return <p className="text-sm text-[var(--muted-foreground)]">{t("loading")}</p>;
  if (state.kind === "failed") return <p className="text-sm text-[var(--muted-foreground)]">{t("failed")}</p>;
  if (state.kind === "journal-only") return <p className="text-sm text-[var(--muted-foreground)]">{t("journalOnly")}</p>;
  if (!state.cards.length) return null;
  return (
    <div className="pt-2 border-t border-[var(--border)]">
      <h3 className="text-sm font-semibold mb-2">{t("heading")}</h3>
      <CourseSectionsView courses={state.cards} includeQuiz headingLevel={4} />
    </div>
  );
}

/**
 * "Test account" and "Former staff" (spec 7.4): the roster lists everyone
 * who is a learner now, and says which of them the statistics leave out.
 * Nothing for anyone else. (Exported for its tests.)
 */
export function LearnerLabels({
  learner,
  className = "",
}: {
  learner: Pick<FacilitatorLearner, "testAccount" | "formerStaff">;
  className?: string;
}) {
  const t = useTranslations("facilitator");
  if (!learner.testAccount && !learner.formerStaff) return null;
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      {learner.testAccount ? (
        <Badge variant="muted" className="text-[10px]">
          {t("testAccount")}
        </Badge>
      ) : null}
      {learner.formerStaff ? (
        <Badge variant="muted" className="text-[10px]">
          {t("formerStaff")}
        </Badge>
      ) : null}
    </div>
  );
}

/**
 * Where the learner is, how long they've spent, how their quizzes went, and
 * the choice they made in the applied scenario, once they have. (Exported
 * for its tests.)
 */
export function ActivityPanel({ learner }: { learner: FacilitatorLearner }) {
  const t = useTranslations("facilitator");
  const tStage = useTranslations("course.stageLabel");
  const locale = useLocale();

  // The lesson by the step name the learner sees (D58): a course created in
  // the CMS names its own lessons, and may rename the standard ones; a
  // built-in course's lesson has its standard name.
  const positionLabel =
    learner.currentStage === "complete"
      ? t("completedAll")
      : learner.currentStageLabel
        ? learner.currentStageLabel
        : isLegacySectionId(learner.currentStage)
          ? tStage(learner.currentStage)
          : "—";

  // Time per lesson: the seven standard lessons by their standard names,
  // across courses, then one row for the rest — lessons of a course's own —
  // so the rows add up to the time on task, as the statistics count it
  // (spec 6; statistics per lesson come after launch).
  const rows: { key: string; label: string; seconds: number }[] = STAGES.filter(
    (s) => (learner.secondsByStage[s] ?? 0) > 0
  ).map((s) => ({ key: s, label: tStage(s), seconds: learner.secondsByStage[s] }));
  const other =
    learner.secondsTotal - rows.reduce((sum, r) => sum + r.seconds, 0);
  if (other > 0) {
    rows.push({ key: "other", label: t("otherLessons"), seconds: other });
  }
  const maxStage = Math.max(1, ...rows.map((r) => r.seconds));

  return (
    <div className="mb-6 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-4">
      <p className="text-xs uppercase tracking-wider text-[var(--muted-foreground)] font-semibold mb-3">
        {t("activityTitle")}
      </p>

      {/* One card under the other on a narrow screen: "Currently on" is a
          step name an editor wrote, up to 40 characters. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <MiniStat
          icon={MapPin}
          label={t("currentlyOn")}
          value={positionLabel}
          lang={
            positionLabel === learner.currentStageLabel
              ? learner.currentStageLabelLang
              : undefined
          }
        />
        <MiniStat
          icon={Clock}
          label={t("timeOnTask")}
          value={formatDuration(learner.secondsTotal)}
        />
        <MiniStat
          icon={Activity}
          label={t("lastActive")}
          value={
            learner.lastActiveAt
              ? relativeTime(learner.lastActiveAt, locale)
              : "—"
          }
        />
      </div>

      {learner.currentCourse ? (
        <p className="mt-2 text-xs text-[var(--muted-foreground)]">
          <Named
            format={(course) => t("inCourse", { course })}
            name={learner.currentCourse}
            lang={learner.currentCourseLang}
          />
        </p>
      ) : null}

      {rows.length ? (
        <div className="mt-3 space-y-1.5">
          {rows.map((r) => (
            <div key={r.key} className="flex items-center gap-2 text-xs">
              {/* Wraps rather than cuts: "Andere Lektionen", the Greek names. */}
              <span className="w-24 flex-shrink-0 text-[var(--muted-foreground)] break-words hyphens-auto">
                {r.label}
              </span>
              <div className="flex-1 h-1.5 rounded-full bg-[var(--surface)] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[var(--accent)]/60"
                  style={{ width: `${(r.seconds / maxStage) * 100}%` }}
                />
              </div>
              <span className="tabular-nums text-[var(--muted-foreground)] w-12 text-right">
                {formatDuration(r.seconds)}
              </span>
            </div>
          ))}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap gap-2">
        <QuizPill
          label={t("quizAssessment")}
          correct={learner.assessmentCorrect}
          total={learner.assessmentTotal}
        />
        <QuizPill
          label={t("quizPractice")}
          correct={learner.simulationCorrect}
          total={learner.simulationTotal}
        />
        <QuizPill
          label={t("quizVideo")}
          correct={learner.videoCorrect}
          total={learner.videoAnswered}
        />
      </div>

      {/* The choice made in the applied scenario: progress, which the
          learner's organisation always sees (D82), not Comp Card text. Each
          part in the language it is written in (WCAG 3.1.2). Only once a
          choice is made: many courses have no applied scenario. */}
      {learner.scenario ? (
        <p className="mt-3 text-xs text-[var(--muted-foreground)]">
          <span className="font-medium text-[var(--foreground)]">{t("scenarioChoice")}:</span>{" "}
          {learner.scenario.map((part, i) => (
            <Fragment key={i}>
              {i ? " → " : null}
              <span lang={part.lang}>{part.text}</span>
            </Fragment>
          ))}
        </p>
      ) : null}
    </div>
  );
}

function MiniStat({
  icon: Icon,
  label,
  value,
  lang,
}: {
  icon: typeof MapPin;
  label: string;
  value: string;
  /** The value's language when it isn't the page's (WCAG 3.1.2). */
  lang?: string;
}) {
  return (
    <div className="min-w-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5">
      <Icon className="h-3.5 w-3.5 text-[var(--accent)]" />
      {/* A long word (a German step name) breaks rather than running out. */}
      <p
        className="mt-1 text-sm font-semibold leading-tight hyphens-auto wrap-anywhere"
        lang={lang}
      >
        {value}
      </p>
      <p className="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)]">
        {label}
      </p>
    </div>
  );
}

function QuizPill({
  label,
  correct,
  total,
}: {
  label: string;
  correct: number;
  total: number;
}) {
  const tone =
    total === 0
      ? "muted"
      : correct === total
        ? "success"
        : correct >= total / 2
          ? "accent"
          : "warn";
  const cls =
    tone === "success"
      ? "border-[var(--success)]/30 bg-[var(--success)]/10 text-[var(--success)]"
      : tone === "warn"
        ? "border-[var(--warning)]/30 bg-[var(--warning)]/10 text-[var(--warning)]"
        : tone === "accent"
          ? "border-[var(--accent)]/30 bg-[var(--accent)]/10 text-[var(--accent)]"
          : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted-foreground)]";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${cls}`}
    >
      {label}: {total === 0 ? "—" : `${correct}/${total}`}
    </span>
  );
}
