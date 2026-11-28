import { expect, test } from "vitest";
import { parseDuration } from "../src/duration";

test("parses hours, days, weeks", () => {
  expect(parseDuration("36h")).toBe(36 * 3_600_000);
  expect(parseDuration("5d")).toBe(5 * 86_400_000);
  expect(parseDuration("2w")).toBe(14 * 86_400_000);
  expect(parseDuration("1.5d")).toBe(36 * 3_600_000);
});

test("rejects bad input", () => {
  for (const bad of ["", "5", "d", "-1d", "5s", "5 d", "0d"]) {
    expect(() => parseDuration(bad)).toThrow(`invalid duration: ${bad}`);
  }
});

test("minutes parse", () => expect(parseDuration("15m")).toBe(900_000));
