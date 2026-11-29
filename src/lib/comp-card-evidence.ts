/**
 * D120: what the ready-made Comp Card sections show for one course, drawn
 * from the learner's own answers where they live (D56, D62): practice (the
 * option chosen), scenario (the choices made), quiz (correct answers, per
 * quick check), reflection (each question with its answer) and rating (each
 * statement with its value), in the order of the course's lessons and of
 * their content. Only what the learner answered is listed; a quick check
 * counts once it is checked, scored as the facilitators' view scores it
 * (scoreAssessment).
 *
 * Pure: the caller loads the course as its learners get it
 * (getLearnerCourse) and the enrolment row.
 */

import { readAssessment, scoreAssessment } from "@/lib/assessment-progress";
import type { AssessmentQuestion, CourseStage, Locale } from "@/lib/cms/types";
import type { PartKey, ResolvedPart } from "@/lib/cms/sections/contract";
import type { LearnerCourse } from "@/lib/cms/learner-course";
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

/**
 * The ready-made sections' content for one course and one learner. Every
 * kind is worked out; the caller shows the kinds the course chose.
 */
export function courseEvidence(course: LearnerCourse, answers: Partial<Record<PartKey, StoredAnswer>>): CourseEvidence {
  const out: CourseEvidence = { practice: [], scenario: [], quiz: [], reflection: [], rating: [] };
  for (const lesson of course.lessons) {
    const where = { lesson: lesson.label, ...(lesson.lang ? { lessonLang: lesson.lang } : {}) };
    const push = (kind: Exclude<ReadyMadeKind, "quiz">, lines: EvidenceLine[], title?: string) => {
      if (lines.length) out[kind].push({ ...where, ...(title ? { title } : {}), lines });
    };
    const pushQuiz = (score: { correct: number; total: number } | null, title?: string) => {
      if (score) out.quiz.push({ ...where, ...(title ? { title } : {}), ...score });
    };

    if (lesson.kind === "stage") {
      const stage = lesson.stage;
      if (stage.simulation) push("practice", practiceLines(stage.simulation, answers["simulation/main"]));
      if (stage.scenario) push("scenario", scenarioLines(stage.scenario, answers["scenario/main"]));
      if (stage.assessment) pushQuiz(quizScore(stage.assessment.questions, answers["assessment/main"]));
      if (stage.reflection) {
        const prompts = stage.reflection.prompts.map((p, i) => ({ id: LEGACY_PROMPT_IDS[i] ?? `p${i + 1}`, label: p.label }));
        push("reflection", reflectionLines(prompts, answers["reflection/main"]));
      }
      continue;
    }

    for (const part of lesson.section.parts as ResolvedPart[]) {
      const answer = answers[`${lesson.id}/${part.id}` as PartKey];
      const title = "title" in part && part.title ? part.title : undefined;
      switch (part.type) {
        case "practice":
          push("practice", practiceLines(part.simulation as Simulation, answer), title);
          break;
        case "scenario":
          push("scenario", scenarioLines(part.scenario, answer), title);
          break;
        case "quiz":
          pushQuiz(quizScore(part.assessment.questions, answer), title);
          break;
        case "reflection":
          push("reflection", reflectionLines(part.prompts, answer), title);
          break;
        case "rating":
          push("rating", ratingLines(part.statements, answer), title);
          break;
        default:
          break;
      }
    }
  }
  return out;
}
