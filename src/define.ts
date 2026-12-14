import { parseDuration } from "./duration";
import type {
  CandidateInput,
  Category,
  Duration,
  Mode,
  NudgeOptions,
  OrganizationCandidateInput,
  Recipients,
  SequenceDef,
  StepDef,
  StepPreview,
  StopFn,
  Template,
  Trigger,
} from "./types";

export const NAME_RE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** Events the plugin records per person: they belong to person sequences only. */
export const USER_EVENTS = new Set(["signup", "login", "email_verified"]);
/** Events the plugin records per organization (with Better Auth's organization plugin): organization sequences only. */
export const ORGANIZATION_EVENTS = new Set([
  "organization.created",
  "member.invited",
  "member.added",
  "member.removed",
]);
const DAY_MS = 86_400_000;

/** A refused input (a bad event name, a bad sequence): the endpoints answer it with a 400. */
export class ValidationError extends Error {}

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
 * @param opts - The step id, the template, the category (default "marketing") and the sample values the admin
 * renders it with (`preview`: name, locale, data, labels, organization; optional).
 * @returns The step definition with its delay in milliseconds.
 */
export function step<D = Record<string, unknown>>(
  after: Duration,
  opts: { id: string; template: Template<D>; category?: Category; preview?: StepPreview },
): StepDef {
  return {
    // The id is part of the send key: a stable id lets steps be inserted or removed without resending.
    id: opts.id,
    after,
    afterMs: parseDuration(after),
    template: opts.template as Template,
    category: opts.category ?? "marketing",
    preview: opts.preview,
  };
}

interface SequenceOptionsBase {
  label?: string;
  description?: string;
  start?: Trigger;
  steps: StepDef[];
  stopWhen?: Trigger | StopFn | Array<Trigger | StopFn>;
  stillEligible?: StopFn;
  mode?: Mode;
}
/** A sequence about a person: one email per person. */
export interface UserSequenceOptions extends SequenceOptionsBase {
  scope?: "user";
  candidates?: (args: { now: Date; window: { from: Date; to: Date } }) => Promise<CandidateInput[]>;
}
/** A sequence about an organization (Better Auth's organization plugin): one email per recipient. */
export interface OrganizationSequenceOptions extends SequenceOptionsBase {
  scope: "organization";
  candidates?: (args: { now: Date; window: { from: Date; to: Date } }) => Promise<OrganizationCandidateInput[]>;
  /** Member roles, or a function returning user ids (default `["owner"]`). */
  recipients?: Recipients;
}

/**
 * Defines a sequence of reminder emails.
 * @param id - Sequence id, matching /^[a-z0-9][a-z0-9_.-]{0,63}$/.
 * @param opts - scope (default "user"), start or candidates (exactly one), steps, stop conditions, recipients
 * (organization scope, default ["owner"]), mode (default "dry_run"), and the label and description shown on the
 * preferences page (optional).
 * @returns The sequence definition, with stopWhen normalized to an array.
 */
export function sequence(id: string, opts: UserSequenceOptions | OrganizationSequenceOptions): SequenceDef {
  const { stopWhen, mode, scope, ...rest } = opts;
  return {
    id,
    ...rest,
    scope: scope ?? "user",
    stopWhen: stopWhen === undefined ? [] : [stopWhen].flat(),
    mode: mode ?? "dry_run",
  };
}

/**
 * Checks sequences at startup and throws on the first problem.
 * @param seqs - The sequences to check.
 * @throws Error naming the offending sequence or event.
 */
export function validateSequences(seqs: SequenceDef[]): void {
  const ids = new Set<string>();
  for (const s of seqs) {
    if (!NAME_RE.test(s.id)) throw new ValidationError(`invalid sequence id: ${s.id}`);
    // "all" and "suppressed" are unsubscribe scopes: a sequence with one of these ids would be read as them.
    if (s.id === "all" || s.id === "suppressed") throw new ValidationError(`sequence id "${s.id}" is reserved`);
    if (ids.has(s.id)) throw new ValidationError(`duplicate sequence id: ${s.id}`);
    ids.add(s.id);
    if (s.steps.length === 0) throw new ValidationError(`${s.id} has no steps`);
    if (!s.start === !s.candidates) throw new ValidationError(`${s.id} needs exactly one of start or candidates`);
    const org = s.scope === "organization";
    if (s.scope !== "user" && !org) throw new ValidationError(`${s.id}: scope must be "user" or "organization"`);
    if (s.recipients !== undefined) {
      if (!org) throw new ValidationError(`${s.id}: recipients needs scope "organization"`);
      const r = s.recipients;
      if (
        typeof r !== "function" &&
        (!Array.isArray(r) || r.length === 0 || r.some((x) => typeof x !== "string" || !x))
      )
        throw new ValidationError(`${s.id}: recipients must be a non-empty list of roles or a function`);
    }
    const stepIds = new Set<string>();
    for (const [i, st] of s.steps.entries()) {
      if (!st.id) throw new ValidationError(`sequence "${s.id}": every step needs an id`);
      if (!NAME_RE.test(st.id)) throw new ValidationError(`invalid step id: ${st.id} in ${s.id}`);
      if (stepIds.has(st.id)) throw new ValidationError(`duplicate step id ${st.id} in ${s.id}`);
      stepIds.add(st.id);
      if (i > 0 && st.afterMs < s.steps[i - 1].afterMs)
        throw new ValidationError(`steps of ${s.id} must be in ascending order`);
    }
    if (s.start) checkTrigger(s.start, s);
    for (const w of s.stopWhen) {
      if (typeof w === "function") continue;
      checkTrigger(w, s);
      if (w.event === "signup" || w.event === "organization.created")
        throw new ValidationError(`${w.event} cannot be a stop condition`);
    }
  }
}

/**
 * Checks the send window at startup.
 * @param options - The nudge options (sendWindow and grace, default 48h).
 * @throws ValidationError on hours that are not whole numbers from 0 to 23, equal hours, an unknown default time
 * zone, or a grace under 24h (a step due outside the window must still be in grace when the window opens).
 */
export function validateSendWindow(options: Pick<NudgeOptions, "sendWindow" | "grace">): void {
  const w = options.sendWindow;
  if (!w) return;
  const hour = (h: number) => Number.isInteger(h) && h >= 0 && h <= 23;
  if (!hour(w.from) || !hour(w.to))
    throw new ValidationError("sendWindow from and to must be whole hours from 0 to 23");
  if (w.from === w.to) throw new ValidationError("sendWindow from and to must differ");
  if (w.defaultTimeZone !== undefined) {
    try {
      new Intl.DateTimeFormat(undefined, { timeZone: w.defaultTimeZone });
    } catch {
      throw new ValidationError(`invalid sendWindow defaultTimeZone: ${w.defaultTimeZone}`);
    }
  }
  if (parseDuration(options.grace ?? "48h") < DAY_MS)
    throw new ValidationError("grace must be at least 24h with a sendWindow");
}

/**
 * Checks retention at startup.
 * @param options - The nudge options (retention, grace default 48h, sequences).
 * @throws ValidationError when retention is under the longest step delay plus grace plus one day, giving that minimum
 * in whole days.
 */
export function validateRetention(options: Pick<NudgeOptions, "retention" | "grace" | "sequences">): void {
  if (options.retention === undefined || options.retention === false) return;
  const min = minRetentionMs(options);
  if (parseDuration(options.retention) < min)
    throw new ValidationError(`retention must be at least ${Math.ceil(min / DAY_MS)}d`);
}

/**
 * The shortest retention that keeps every key still guarding against a resend.
 * @param options - The nudge options (grace default 48h, sequences).
 * @returns The longest step delay plus grace plus one day, in milliseconds.
 */
const minRetentionMs = (options: Pick<NudgeOptions, "grace" | "sequences">) =>
  Math.max(0, ...options.sequences.flatMap((s) => s.steps.map((st) => st.afterMs))) +
  parseDuration(options.grace ?? "48h") +
  DAY_MS;

/**
 * The retention a run applies.
 * @param options - The nudge options (retention, grace, sequences).
 * @returns The retention in milliseconds (365 days, or the minimum when longer, by default), or null for `false`.
 */
export function retentionMs(options: Pick<NudgeOptions, "retention" | "grace" | "sequences">): number | null {
  if (options.retention === false) return null;
  if (options.retention !== undefined) return parseDuration(options.retention);
  return Math.max(365 * DAY_MS, minRetentionMs(options));
}

function checkTrigger(t: Trigger, s: SequenceDef): void {
  if (!NAME_RE.test(t.event)) throw new ValidationError(`invalid event name: ${t.event}`);
  if ((t.event === "signup" || t.event === "organization.created") && t.kind === "last")
    throw new ValidationError(`${t.event} can only be used with on()`);
  if (s.scope === "organization" && USER_EVENTS.has(t.event))
    throw new ValidationError(`${s.id}: ${t.event} is a person event, an organization sequence cannot use it`);
  if (s.scope !== "organization" && ORGANIZATION_EVENTS.has(t.event))
    throw new ValidationError(`${s.id}: ${t.event} is an organization event: set scope "organization"`);
}
