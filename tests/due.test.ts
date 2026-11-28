import { describe, expect, test } from "vitest";
import { step } from "../src/define";
import { parseDuration } from "../src/duration";
import { dueStep, scanWindow } from "../src/engine/due";

const t = () => ({ subject: "s", text: "x" });
const now = new Date("2026-11-28T12:00:00Z");
const G = parseDuration("48h");
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const hoursAgo = (n: number) => new Date(now.getTime() - n * 3_600_000);
const steps = [step("5d", { id: "5d", template: t }), step("10d", { id: "10d", template: t })];

describe("due", () => {
  test("dueStep picks the highest step that is due within grace", () => {
    expect(dueStep(daysAgo(4), steps, G, now)).toBeNull();
    expect(dueStep(daysAgo(5), steps, G, now)?.index).toBe(0);
    expect(dueStep(daysAgo(7), steps, G, now)?.index).toBe(0); // exactly 48 h late: still due
    expect(dueStep(hoursAgo(5 * 24 + 49), steps, G, now)).toBeNull(); // grace exceeded, 10d not due yet
    expect(dueStep(daysAgo(10), steps, G, now)?.index).toBe(1); // gap: only the last step is sent
    expect(dueStep(daysAgo(180), steps, G, now)).toBeNull(); // first deployment: nothing
  });

  test("dueStep reports when the step became due", () => {
    expect(dueStep(daysAgo(10), steps, G, now)?.dueAt).toEqual(now);
  });

  test("scanWindow spans from the last step plus grace to the first step", () => {
    expect(scanWindow(steps, G, now)).toEqual({ from: daysAgo(12), to: daysAgo(5) });
  });
});
