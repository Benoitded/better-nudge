import type { StepDef } from "../types";

/**
 * Anchors a run must scan: old enough for the last step to be due within grace, young enough for the first step to be due.
 * @param steps - The sequence steps, in ascending order.
 * @param graceMs - The grace window in milliseconds.
 * @param now - The run time.
 * @returns The inclusive window of anchor dates.
 */
export function scanWindow(steps: StepDef[], graceMs: number, now: Date): { from: Date; to: Date } {
  const first = steps[0];
  const last = steps[steps.length - 1];
  return {
    from: new Date(now.getTime() - last.afterMs - graceMs),
    to: new Date(now.getTime() - first.afterMs),
  };
}

/**
 * Finds the highest step that is due for an anchor and still within its grace window (both bounds inclusive).
 * @param anchor - The anchor date of the candidate.
 * @param steps - The sequence steps, in ascending order.
 * @param graceMs - The grace window in milliseconds.
 * @param now - The run time.
 * @returns The step index and its due date, or null when no step is due.
 */
export function dueStep(
  anchor: Date,
  steps: StepDef[],
  graceMs: number,
  now: Date,
): { index: number; dueAt: Date } | null {
  for (let index = steps.length - 1; index >= 0; index--) {
    const dueAt = new Date(anchor.getTime() + steps[index].afterMs);
    const lateBy = now.getTime() - dueAt.getTime();
    if (lateBy >= 0 && lateBy <= graceMs) return { index, dueAt };
  }
  return null;
}
