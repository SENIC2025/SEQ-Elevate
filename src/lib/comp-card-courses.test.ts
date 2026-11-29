import { describe, expect, it } from "vitest";
import { forFacilitators, shownSections, type CourseCard } from "./comp-card-courses";

const card = (sections: CourseCard["sections"]): CourseCard => ({ slug: "c", title: "C", locale: "en", sections, answers: {} });
const item = { lesson: "L", lines: [{ prompt: "P", answer: "A" }] };

describe("forFacilitators (D120)", () => {
  it("never gives a facilitator the course's reflection or self-assessment answers", () => {
    const cards = forFacilitators([
      card([
        { id: "c-aaaaaaaa", kind: "reflection", items: [item] },
        { id: "c-bbbbbbbb", kind: "rating", items: [item] },
        { id: "c-cccccccc", kind: "practice", items: [item] },
        { id: "c-dddddddd", kind: "own", title: "T", questions: [] },
      ]),
      card([{ id: "c-eeeeeeee", kind: "reflection", items: [item] }]),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0].sections.map((s) => s.kind)).toEqual(["practice", "own"]);
  });
});

describe("shownSections", () => {
  it("leaves out ready-made sections with nothing answered, and quiz scores unless asked for", () => {
    const c = card([
      { id: "c-aaaaaaaa", kind: "practice", items: [] },
      { id: "c-bbbbbbbb", kind: "quiz", items: [{ lesson: "L", correct: 1, total: 2 }] },
      { id: "c-cccccccc", kind: "own", title: "T", questions: [] },
    ]);
    expect(shownSections(c, { quiz: false }).map((s) => s.kind)).toEqual(["own"]);
    expect(shownSections(c, { quiz: true }).map((s) => s.kind)).toEqual(["quiz", "own"]);
  });
});
