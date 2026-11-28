import { parseDuration } from "./duration";
import type { Category, Duration, Mode, SequenceDef, StepDef, StopFn, Template, Trigger } from "./types";

export const NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/**
 * Trigger on the first occurrence of an event.
 * @param event - Event name (or the reserved "signup", "login", "email_verified").
 * @returns A "first" trigger.
 */
export const on = (event: string): Trigger => ({ kind: "first", event });

/**
 * Trigger on the latest occurrence of an event.
 * @param event - Event name.
 * @returns A "last" trigger.
 */
export const last = (event: string): Trigger => ({ kind: "last", event });

/**
 * Defines one email of a sequence.
 * @param after - Delay after the anchor, such as "5d".
 * @param opts - The template, the category (default "marketing") and optional preview data.
 * @returns The step definition with its delay in milliseconds.
 */
export function step(
  after: Duration,
  opts: { template: Template; category?: Category; preview?: Record<string, unknown> },
): StepDef {
  return {
    after,
    afterMs: parseDuration(after),
    template: opts.template,
    category: opts.category ?? "marketing",
    preview: opts.preview,
  };
}

/**
 * Defines a sequence of reminder emails.
 * @param id - Sequence id, matching /^[a-z0-9][a-z0-9_.-]{0,63}$/.
 * @param opts - start or candidates (exactly one), steps, stop conditions and mode (default "dry_run").
 * @returns The sequence definition, with stopWhen normalized to an array.
 */
export function sequence(
  id: string,
  opts: {
    start?: Trigger;
    candidates?: SequenceDef["candidates"];
    steps: StepDef[];
    stopWhen?: Trigger | StopFn | Array<Trigger | StopFn>;
    stillEligible?: StopFn;
    mode?: Mode;
  },
): SequenceDef {
  const { stopWhen, mode, ...rest } = opts;
  return { id, ...rest, stopWhen: stopWhen === undefined ? [] : [stopWhen].flat(), mode: mode ?? "dry_run" };
}

/**
 * Checks sequences at startup and throws on the first problem.
 * @param seqs - The sequences to check.
 * @throws Error naming the offending sequence or event.
 */
export function validateSequences(seqs: SequenceDef[]): void {
  const ids = new Set<string>();
  for (const s of seqs) {
    if (!NAME_RE.test(s.id)) throw new Error(`invalid sequence id: ${s.id}`);
    if (ids.has(s.id)) throw new Error(`duplicate sequence id: ${s.id}`);
    ids.add(s.id);
    if (s.steps.length === 0) throw new Error(`${s.id} has no steps`);
    if (!s.start === !s.candidates) throw new Error(`${s.id} needs exactly one of start or candidates`);
    for (let i = 1; i < s.steps.length; i++) {
      if (s.steps[i].afterMs < s.steps[i - 1].afterMs) throw new Error(`steps of ${s.id} must be in ascending order`);
    }
    if (s.start) checkTrigger(s.start);
    for (const w of s.stopWhen) {
      if (typeof w === "function") continue;
      checkTrigger(w);
      if (w.event === "signup") throw new Error("signup cannot be a stop condition");
    }
  }
}

function checkTrigger(t: Trigger): void {
  if (!NAME_RE.test(t.event)) throw new Error(`invalid event name: ${t.event}`);
  if (t.event === "signup" && t.kind === "last") throw new Error("signup can only be used with on()");
}
