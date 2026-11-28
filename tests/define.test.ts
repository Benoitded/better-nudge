import { describe, expect, test } from "vitest";
import { last, on, sequence, step, validateSequences } from "../src/define";
import type { Template } from "../src/types";

const t: Template = () => ({ subject: "s", text: "x" });

describe("define", () => {
  test("step defaults to marketing and computes afterMs", () => {
    const s = step("5d", { id: "5d", template: t });
    expect(s).toMatchObject({ id: "5d", after: "5d", afterMs: 5 * 86_400_000, category: "marketing" });
    expect(step("5d", { id: "tips", template: t }).id).toBe("tips");
  });

  test("step ids: the delay by default, validated, unique in a sequence", () => {
    const ok = sequence("a", {
      start: on("x"),
      steps: [
        step("36h", { id: "36h", template: t }),
        step("1.5d", { id: "1.5d", template: t }),
        step("5d", { id: "5d", template: t }),
      ],
    });
    expect(() => validateSequences([ok])).not.toThrow();
    const twice = sequence("a", {
      start: on("x"),
      steps: [step("1d", { id: "1d", template: t }), step("1d", { id: "1d", template: t })],
    });
    expect(() => validateSequences([twice])).toThrow("duplicate step id 1d in a");
    const bad = sequence("a", { start: on("x"), steps: [step("1d", { id: "Bad:Id", template: t })] });
    expect(() => validateSequences([bad])).toThrow("invalid step id: Bad:Id in a");
  });

  test("sequence normalizes stopWhen to an array and defaults mode", () => {
    const q = sequence("welcome", {
      start: on("signup"),
      steps: [step("1d", { id: "1d", template: t })],
      stopWhen: on("search"),
    });
    expect(q.stopWhen).toEqual([{ kind: "first", event: "search" }]);
    expect(q.mode).toBe("dry_run");
    expect(sequence("w", { start: on("x"), steps: [] }).stopWhen).toEqual([]);
  });

  test("validateSequences rejects", () => {
    const s1 = step("1d", { id: "1d", template: t });
    const s2 = step("2d", { id: "2d", template: t });
    const bad =
      (opts: Parameters<typeof sequence>[1], id = "a") =>
      () =>
        validateSequences([sequence(id, opts)]);
    expect(bad({ start: on("x"), steps: [s2, s1] })).toThrow("steps of a must be in ascending order");
    expect(bad({ start: on("x"), steps: [] })).toThrow("a has no steps");
    expect(bad({ steps: [s1] })).toThrow("a needs exactly one of start or candidates");
    expect(bad({ start: on("x"), candidates: async () => [], steps: [s1] })).toThrow(
      "a needs exactly one of start or candidates",
    );
    expect(() =>
      validateSequences([
        sequence("a", { start: on("x"), steps: [s1] }),
        sequence("a", { start: on("y"), steps: [s1] }),
      ]),
    ).toThrow("duplicate sequence id: a");
    expect(bad({ start: on("x"), steps: [s1] }, "Bad:Id")).toThrow("invalid sequence id: Bad:Id");
    expect(bad({ start: on("x"), steps: [s1] }, "all")).toThrow('"all" is reserved');
    expect(bad({ start: on("x"), steps: [s1] }, "suppressed")).toThrow('"suppressed" is reserved');
    expect(bad({ start: on("Search!"), steps: [s1] })).toThrow("invalid event name: Search!");
    expect(bad({ start: on("x"), steps: [s1], stopWhen: on("a:b") })).toThrow("invalid event name: a:b");
    expect(bad({ start: last("signup"), steps: [s1] })).toThrow("signup can only be used with on()");
    expect(bad({ start: on("x"), steps: [s1], stopWhen: last("signup") })).toThrow("signup can only be used with on()");
    expect(bad({ start: on("x"), steps: [s1], stopWhen: on("signup") })).toThrow("signup cannot be a stop condition");
  });

  test("validateSequences accepts a valid set and function stop conditions", () => {
    const s1 = step("1d", { id: "1d", template: t });
    expect(() =>
      validateSequences([
        sequence("a", {
          start: on("signup"),
          steps: [s1, step("1d", { id: "again", template: t })],
          stopWhen: [on("login"), () => true],
        }),
        sequence("b", { candidates: async () => [], steps: [s1] }),
      ]),
    ).not.toThrow();
  });
});

test("a step without id is refused", () =>
  expect(() =>
    validateSequences([
      sequence("a", { start: on("x"), steps: [{ ...step("1d", { id: "s", template: t }), id: "" }] }),
    ]),
  ).toThrow('sequence "a": every step needs an id'));
