import { describe, expect, it } from "vitest";
import type { LearnerCourse } from "@/lib/cms/learner-course";
import { answersOfEnrolment, courseEvidence, courseSources, type EnrolmentAnswers } from "./comp-card-evidence";

const course = {
  slug: "c",
  locale: "en",
  unseen: [],
  lessons: [
    {
      kind: "stage",
      id: "simulation",
      label: "Practice",
      stage: {
        key: "simulation",
        title: "t",
        simulation: {
          prompt: "What do you do?",
          instruction: "",
          options: [
            { id: "a", text: "Listen", isBest: true, feedback: "" },
            { id: "b", text: "Interrupt", isBest: false, feedback: "" },
          ],
        },
      },
    },
    {
      kind: "stage",
      id: "scenario",
      label: "Scenario",
      lang: "en",
      stage: {
        key: "scenario",
        title: "t",
        scenario: {
          setup: "",
          question: "First?",
          followupQuestion: "Then?",
          choices: [{ id: "r1", text: "Ask", outcome: "", quality: "good", followups: [{ id: "f1", text: "Thank", outcome: "", quality: "good" }] }],
        },
      },
    },
    {
      kind: "stage",
      id: "reflection",
      label: "Reflect",
      stage: { key: "reflection", title: "t", reflection: { intro: "", prompts: [{ label: "P one", placeholder: "" }, { label: "P two", placeholder: "" }] } },
    },
    {
      kind: "stage",
      id: "assessment",
      label: "Quiz",
      stage: {
        key: "assessment",
        title: "t",
        assessment: {
          intro: "",
          questions: [
            { id: "q1", question: "?", options: [], correctOptionId: "x" },
            { id: "q2", question: "?", options: [], correctOptionId: "y" },
          ],
        },
      },
    },
    {
      kind: "section",
      id: "s-abcdefgh",
      label: "My lesson",
      section: {
        key: "s-abcdefgh",
        label: "My lesson",
        title: "t",
        skipped: 0,
        parts: [
          { id: "p-text0000", type: "text", blocks: [] },
          { id: "p-rate0000", type: "rating", title: "How sure?", minLabel: "low", maxLabel: "high", statements: [{ id: "st1", text: "I can listen" }, { id: "st2", text: "I can ask" }] },
          { id: "p-quiz0000", type: "quiz", assessment: { intro: "", questions: [{ id: "k1", question: "?", options: [], correctOptionId: "z" }] } },
          { id: "p-refl0000", type: "reflection", prompts: [{ id: "r1", label: "Own prompt", placeholder: "" }] },
        ],
      },
    },
  ],
} as unknown as LearnerCourse;

const row = (over: Partial<EnrolmentAnswers> = {}): EnrolmentAnswers => ({
  simulationChoice: null,
  simulationCorrect: null,
  scenarioRoot: null,
  scenarioFollowup: null,
  reflection: {},
  assessment: {},
  responses: null,
  ...over,
});

describe("answersOfEnrolment", () => {
  it("reads the four standard answers from their columns and the rest from responses", () => {
    const answers = answersOfEnrolment(
      row({
        simulationChoice: "a",
        simulationCorrect: true,
        scenarioRoot: "r1",
        scenarioFollowup: "f1",
        reflection: { p1: "Felt good", p2: "  ", p9: "ignored" },
        assessment: { answers: { q1: "x", q2: "n" }, checked: true },
        responses: {
          v: 1,
          items: {
            "s-abcdefgh/p-rate0000": { type: "rating", values: { st1: 4 }, at: "2026-11-01T00:00:00.000Z" },
            "simulation/main": { type: "practice", optionId: "b", correct: false, at: "2026-11-01T00:00:00.000Z" },
          },
        },
      })
    );
    expect(answers["simulation/main"]).toEqual({ type: "practice", optionId: "a", correct: true });
    expect(answers["scenario/main"]).toEqual({ type: "scenario", rootId: "r1", followupId: "f1" });
    expect(answers["reflection/main"]).toEqual({ type: "reflection", text: { p1: "Felt good" } });
    expect(answers["assessment/main"]).toEqual({ type: "quiz", answers: { q1: "x", q2: "n" }, checked: true });
    expect(answers["s-abcdefgh/p-rate0000"]).toEqual({ type: "rating", values: { st1: 4 } });
  });

  it("has nothing for an empty row", () => {
    expect(answersOfEnrolment(row())).toEqual({});
  });
});

describe("courseEvidence", () => {
  it("lists what the learner answered, by kind, in lesson order", () => {
    const answers = answersOfEnrolment(
      row({
        simulationChoice: "a",
        scenarioRoot: "r1",
        scenarioFollowup: "f1",
        reflection: { p2: "Second" },
        assessment: { answers: { q1: "x", q2: "n" }, checked: true },
        responses: {
          v: 1,
          items: {
            "s-abcdefgh/p-rate0000": { type: "rating", values: { st2: 5 }, at: "x" },
            "s-abcdefgh/p-quiz0000": { type: "quiz", answers: { k1: "z" }, checked: true, at: "x" },
            "s-abcdefgh/p-refl0000": { type: "reflection", text: { r1: "Mine" }, at: "x" },
          },
        },
      })
    );
    const e = courseEvidence(course, answers);
    expect(e.practice).toEqual([{ lesson: "Practice", lines: [{ prompt: "What do you do?", answer: "Listen" }] }]);
    expect(e.scenario).toEqual([
      { lesson: "Scenario", lessonLang: "en", lines: [{ prompt: "First?", answer: "Ask" }, { prompt: "Then?", answer: "Thank" }] },
    ]);
    expect(e.reflection).toEqual([
      { lesson: "Reflect", lines: [{ prompt: "P two", answer: "Second" }] },
      { lesson: "My lesson", lines: [{ prompt: "Own prompt", answer: "Mine" }] },
    ]);
    expect(e.quiz).toEqual([
      { lesson: "Quiz", correct: 1, total: 2 },
      { lesson: "My lesson", correct: 1, total: 1 },
    ]);
    expect(e.rating).toEqual([{ lesson: "My lesson", title: "How sure?", lines: [{ prompt: "I can ask", answer: "5", scale: 5 }] }]);
  });

  it("leaves out unchecked quizzes, unknown options and empty answers", () => {
    const e = courseEvidence(
      course,
      answersOfEnrolment(row({ simulationChoice: "zz", scenarioRoot: "nope", assessment: { answers: { q1: "x" }, checked: false } }))
    );
    expect(e).toEqual({ practice: [], scenario: [], quiz: [], reflection: [], rating: [] });
  });
});

describe("courseSources (D122)", () => {
  it("names each kind's lessons and questions, in lesson order, whoever has answered", () => {
    expect(courseSources(course)).toEqual({
      practice: [{ lessonId: "simulation", lesson: "Practice", questions: ["What do you do?"] }],
      scenario: [{ lessonId: "scenario", lesson: "Scenario", questions: ["First?", "Then?"] }],
      quiz: [
        { lessonId: "assessment", lesson: "Quiz", questions: ["?", "?"] },
        { lessonId: "s-abcdefgh", lesson: "My lesson", questions: ["?"] },
      ],
      reflection: [
        { lessonId: "reflection", lesson: "Reflect", questions: ["P one", "P two"] },
        { lessonId: "s-abcdefgh", lesson: "My lesson", questions: ["Own prompt"] },
      ],
      rating: [{ lessonId: "s-abcdefgh", lesson: "My lesson", title: "How sure?", questions: ["I can listen", "I can ask"] }],
    });
  });

  it("leaves out an exercise with nothing to ask, and a follow-up question no choice leads to", () => {
    const lessons = [
      {
        kind: "stage",
        id: "scenario",
        label: "Scenario",
        stage: { key: "scenario", title: "t", scenario: { setup: "", question: "First?", followupQuestion: "Then?", choices: [{ id: "r1", text: "Ask", outcome: "", quality: "good" }] } },
      },
      {
        kind: "section",
        id: "reflection",
        label: "Reflection",
        section: { key: "reflection", label: "Reflection", title: "t", skipped: 0, parts: [{ id: "main", type: "reflection", prompts: [] }] },
      },
    ] as unknown as LearnerCourse["lessons"];
    const sources = courseSources({ lessons });
    expect(sources.scenario).toEqual([{ lessonId: "scenario", lesson: "Scenario", questions: ["First?"] }]);
    expect(sources.reflection).toEqual([]);
  });
});
