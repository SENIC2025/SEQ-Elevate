/**
 * D120: what the ready-made Comp Card sections show for one course, drawn
 * from the learner's own answers where they live (D56, D62): practice (the
 * option chosen), scenario (the choices made), quiz (correct answers, per
 * quick check), reflection (each question with its answer) and rating (each
 * statement with its value), in the order of the course's lessons and of
 * their content. Only what the learner answered is listed; a quick check
 * counts once it is checked, scored as the facilitators' view scores it
 * (scoreAssessment). And, for the course's editors, which exercises each
 * section draws from (D122, courseSources): the same walk, without answers.
 *
 * Pure: the caller loads the course as its learners get it
 * (getLearnerCourse) and the enrolment row.
 */

import { readAssessment, scoreAssessment } from "@/lib/assessment-progress";
import type { AssessmentQuestion, CourseStage, Locale } from "@/lib/cms/types";
import type { PartKey, ResolvedPart } from "@/lib/cms/sections/contract";
import type { LearnerCourse, LearnerLesson } from "@/lib/cms/learner-course";
import { LEGACY_PROMPT_IDS, type StoredAnswer } from "@/lib/learner-progress/contract";
import { readResponses } from "@/lib/learner-progress/parse";
import type { ReadyMadeKind } from "./comp-card-sections";

/** One question and the learner's answer to it. `scale`: a rating's value. */
export interface EvidenceLine {
  prompt: string;
  answer: string;
  scale?: number;
}

/** One exercise of the course: the lesson it is in, its own title, and the learner's answers. */
export interface EvidenceItem {
  lesson: string;
  lessonLang?: Locale;
  title?: string;
  lines: EvidenceLine[];
}

/** One quick check: correct answers out of those answered, once checked. */
export interface QuizEvidence {
  lesson: string;
  lessonLang?: Locale;
  title?: string;
  correct: number;
  total: number;
}

export interface CourseEvidence {
  practice: EvidenceItem[];
  scenario: EvidenceItem[];
  quiz: QuizEvidence[];
  reflection: EvidenceItem[];
  rating: EvidenceItem[];
}

export const NO_EVIDENCE: CourseEvidence = Object.freeze({
  practice: [],
  scenario: [],
  quiz: [],
  reflection: [],
  rating: [],
}) as unknown as CourseEvidence;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What an enrolment row holds of the learner's answers. */
export interface EnrolmentAnswers {
  simulationChoice: string | null;
  simulationCorrect: boolean | null;
  scenarioRoot: string | null;
  scenarioFollowup: string | null;
  reflection: unknown;
  assessment: unknown;
  responses: unknown;
}

/**
 * Every answer of an enrolment, by PartKey: the four standard ones from
 * their columns (D56), the rest from `responses` (readResponses).
 */
export function answersOfEnrolment(row: EnrolmentAnswers): Partial<Record<PartKey, StoredAnswer>> {
  const out: Partial<Record<PartKey, StoredAnswer>> = { ...readResponses(row.responses) };
  if (row.simulationChoice) {
    out["simulation/main"] = { type: "practice", optionId: row.simulationChoice, correct: row.simulationCorrect === true };
  }
  if (row.scenarioRoot) {
    out["scenario/main"] = {
      type: "scenario",
      rootId: row.scenarioRoot,
      ...(row.scenarioFollowup ? { followupId: row.scenarioFollowup } : {}),
    };
  }
  if (isRecord(row.reflection)) {
    const text: Record<string, string> = {};
    for (const id of LEGACY_PROMPT_IDS) {
      const value = row.reflection[id];
      if (typeof value === "string" && value.trim()) text[id] = value;
    }
    if (Object.keys(text).length) out["reflection/main"] = { type: "reflection", text };
  }
  const assessment = readAssessment(row.assessment);
  if (assessment.checked || Object.keys(assessment.answers).length) {
    out["assessment/main"] = { type: "quiz", answers: { ...assessment.answers }, checked: assessment.checked };
  }
  return out;
}

type Simulation = NonNullable<CourseStage["simulation"]>;
type Scenario = NonNullable<CourseStage["scenario"]>;

function practiceLines(sim: Simulation, answer: StoredAnswer | undefined): EvidenceLine[] {
  if (answer?.type !== "practice") return [];
  const option = sim.options.find((o) => o.id === answer.optionId);
  return option ? [{ prompt: sim.prompt, answer: option.text }] : [];
}

function scenarioLines(sc: Scenario, answer: StoredAnswer | undefined): EvidenceLine[] {
  if (answer?.type !== "scenario") return [];
  const root = sc.choices.find((c) => c.id === answer.rootId);
  if (!root) return [];
  const lines: EvidenceLine[] = [{ prompt: sc.question, answer: root.text }];
  const followup = answer.followupId ? root.followups?.find((f) => f.id === answer.followupId) : undefined;
  if (followup) lines.push({ prompt: sc.followupQuestion, answer: followup.text });
  return lines;
}

function quizScore(questions: readonly AssessmentQuestion[], answer: StoredAnswer | undefined) {
  if (answer?.type !== "quiz" || !answer.checked) return null;
  const score = scoreAssessment(questions, readAssessment({ answers: answer.answers, checked: answer.checked }));
  return score.total > 0 ? score : null;
}

function reflectionLines(prompts: readonly { id: string; label: string }[], answer: StoredAnswer | undefined): EvidenceLine[] {
  if (answer?.type !== "reflection") return [];
  return prompts.flatMap((p) => {
    const text = answer.text[p.id];
    return typeof text === "string" && text.trim() ? [{ prompt: p.label, answer: text }] : [];
  });
}

function ratingLines(statements: readonly { id: string; text: string }[], answer: StoredAnswer | undefined): EvidenceLine[] {
  if (answer?.type !== "rating") return [];
  return statements.flatMap((s) => {
    const value = answer.values[s.id];
    return typeof value === "number" ? [{ prompt: s.text, answer: String(value), scale: value }] : [];
  });
}

/** One exercise of a course as its learners get it: the lesson it is in, and the key its answers are stored under. */
type CourseExercise = { lesson: LearnerLesson; key: PartKey; title?: string } & (
  | { kind: "practice"; simulation: Simulation }
  | { kind: "scenario"; scenario: Scenario }
  | { kind: "quiz"; questions: readonly AssessmentQuestion[] }
  | { kind: "reflection"; prompts: readonly { id: string; label: string }[] }
  | { kind: "rating"; statements: readonly { id: string; text: string }[] }
);

/**
 * Every exercise a ready-made section can draw from, in the order of the
 * course's lessons and of their content. The one walk through a course:
 * what learners answered (courseEvidence) and what editors are told a
 * section draws from (courseSources) can't differ.
 */
function exercisesOf(course: Pick<LearnerCourse, "lessons">): CourseExercise[] {
  const out: CourseExercise[] = [];
  for (const lesson of course.lessons) {
    if (lesson.kind === "stage") {
      const { simulation, scenario, assessment, reflection } = lesson.stage;
      if (simulation) out.push({ lesson, key: "simulation/main", kind: "practice", simulation });
      if (scenario) out.push({ lesson, key: "scenario/main", kind: "scenario", scenario });
      if (assessment) out.push({ lesson, key: "assessment/main", kind: "quiz", questions: assessment.questions });
      if (reflection) {
        const prompts = reflection.prompts.map((p, i) => ({ id: LEGACY_PROMPT_IDS[i] ?? `p${i + 1}`, label: p.label }));
        out.push({ lesson, key: "reflection/main", kind: "reflection", prompts });
      }
      continue;
    }
    for (const part of lesson.section.parts as ResolvedPart[]) {
      const at = { lesson, key: `${lesson.id}/${part.id}` as PartKey, ...("title" in part && part.title ? { title: part.title } : {}) };
      switch (part.type) {
        case "practice":
          out.push({ ...at, kind: "practice", simulation: part.simulation as Simulation });
          break;
        case "scenario":
          out.push({ ...at, kind: "scenario", scenario: part.scenario });
          break;
        case "quiz":
          out.push({ ...at, kind: "quiz", questions: part.assessment.questions });
          break;
        case "reflection":
          out.push({ ...at, kind: "reflection", prompts: part.prompts });
          break;
        case "rating":
          out.push({ ...at, kind: "rating", statements: part.statements });
          break;
        default:
          break;
      }
    }
  }
  return out;
}

/**
 * The ready-made sections' content for one course and one learner. Every
 * kind is worked out; the caller shows the kinds the course chose.
 */
export function courseEvidence(course: LearnerCourse, answers: Partial<Record<PartKey, StoredAnswer>>): CourseEvidence {
  const out: CourseEvidence = { practice: [], scenario: [], quiz: [], reflection: [], rating: [] };
  for (const x of exercisesOf(course)) {
    const { lesson, title } = x;
    const answer = answers[x.key];
    const where = { lesson: lesson.label, ...(lesson.lang ? { lessonLang: lesson.lang } : {}), ...(title ? { title } : {}) };
    if (x.kind === "quiz") {
      const score = quizScore(x.questions, answer);
      if (score) out.quiz.push({ ...where, ...score });
      continue;
    }
    const lines =
      x.kind === "practice"
        ? practiceLines(x.simulation, answer)
        : x.kind === "scenario"
          ? scenarioLines(x.scenario, answer)
          : x.kind === "reflection"
            ? reflectionLines(x.prompts, answer)
            : ratingLines(x.statements, answer);
    if (lines.length) out[x.kind].push({ ...where, lines });
  }
  return out;
}

/** One exercise a ready-made section draws from (D122): its lesson, its own title, and what it asks. */
export interface SourceExercise {
  lessonId: string;
  lesson: string;
  title?: string;
  questions: string[];
}

export type CourseSources = Record<ReadyMadeKind, SourceExercise[]>;

function questionsOf(x: CourseExercise): string[] {
  switch (x.kind) {
    case "practice":
      return [x.simulation.prompt];
    case "scenario":
      return [x.scenario.question, ...(x.scenario.choices.some((c) => c.followups?.length) ? [x.scenario.followupQuestion] : [])];
    case "quiz":
      return x.questions.map((q) => q.question);
    case "reflection":
      return x.prompts.map((p) => p.label);
    case "rating":
      return x.statements.map((s) => s.text);
  }
}

/**
 * What each ready-made section draws from in one course, for its editors
 * (D122): the exercises learners get, with their questions. An exercise
 * that is only a draft, hidden or empty isn't in it, as it isn't on a card.
 */
export function courseSources(course: Pick<LearnerCourse, "lessons">): CourseSources {
  const out: CourseSources = { practice: [], scenario: [], quiz: [], reflection: [], rating: [] };
  for (const x of exercisesOf(course)) {
    const questions = questionsOf(x).filter((q) => typeof q === "string" && q.trim());
    if (!questions.length) continue;
    out[x.kind].push({ lessonId: x.lesson.id, lesson: x.lesson.label, ...(x.title ? { title: x.title } : {}), questions });
  }
  return out;
}
