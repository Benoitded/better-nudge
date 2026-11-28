import { parseDuration } from "../duration";
import { withTimeout } from "../render";
import { MAX_ATTEMPTS, type Store } from "../store";
import type { Candidate, Mode, NudgeOptions, NudgeUser, SequenceDef, SkipReason } from "../types";
import { dueStep, scanWindow } from "./due";

export type Resolved = Required<
  Pick<NudgeOptions, "dailyBudget" | "maxPerRun" | "sendTimeoutMs" | "callbackTimeoutMs">
> &
  NudgeOptions & { graceMs: number; appUrl: string };

export interface Evaluated {
  seq: SequenceDef;
  candidate: Candidate;
  /** Read only for rows that get past the already_sent checks; null otherwise or when the user no longer exists. */
  user: NudgeUser | null;
  stepIndex: number;
  dueAt: Date;
  key: string;
  mode: "live" | "dry_run";
  skip: SkipReason | null;
}

const PAGE = 500;
const DAY_MS = 86_400_000;
const UNSTABLE_MS = 1000;

/**
 * Fills the option defaults the engine relies on.
 * @param options - The nudge options.
 * @param appUrl - The resolved app URL.
 * @returns The options with grace in milliseconds, dailyBudget 1, maxPerRun 200, sendTimeoutMs and callbackTimeoutMs
 * 30000 by default.
 */
export function resolveOptions(options: NudgeOptions, appUrl: string): Resolved {
  return {
    ...options,
    dailyBudget: options.dailyBudget ?? 1,
    maxPerRun: options.maxPerRun ?? 200,
    sendTimeoutMs: options.sendTimeoutMs ?? 30000,
    callbackTimeoutMs: options.callbackTimeoutMs ?? 30000,
    graceMs: parseDuration(options.grace ?? "48h"),
    appUrl,
  };
}

/**
 * The idempotency key of one send. The anchor is in whole seconds: some databases truncate milliseconds.
 * @param mode - The mode the send runs in.
 * @param seqId - The sequence id.
 * @param stepId - The step id (never its index: inserting a step must not change the keys of the others).
 * @param userId - The user id.
 * @param anchor - The candidate's anchor.
 * @returns The key.
 */
export function sendKey(mode: Exclude<Mode, "off">, seqId: string, stepId: string, userId: string, anchor: Date) {
  return `${mode}:${seqId}:${stepId}:${userId}:${Math.floor(anchor.getTime() / 1000)}`;
}

/**
 * The text of an error as stored and logged: its first line, 200 characters at most (driver messages may embed
 * query parameters further down).
 * @param err - The error.
 * @returns The text.
 */
export const errorText = (err: unknown) =>
  (err instanceof Error ? err.message : String(err)).split("\n")[0].slice(0, 200);

const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

/**
 * Walks a keyset-paged query to the end, 500 rows a page; the cursor is a key, never a time.
 * @param fetch - Reads one page after a cursor (null for the first page).
 * @param cursor - The cursor of a row.
 * @returns Every row, page by page.
 */
async function* paged<T>(fetch: (after: string | null) => Promise<T[]>, cursor: (row: T) => string) {
  let after: string | null = null;
  for (;;) {
    const page = await fetch(after);
    yield* page;
    if (page.length < PAGE) return;
    after = cursor(page[page.length - 1]);
  }
}

type Scanned = Candidate & { data: Record<string, unknown>; invalid?: true };

/**
 * The candidates of a sequence whose anchor may fall in the window (custom candidates() may return more).
 * A custom row whose userId is not a non-empty string, or whose anchor is not a valid date, comes back `invalid`
 * (its anchor set to now); a string or number anchor is turned into a Date.
 * @param store - The store.
 * @param opts - The resolved options (callbackTimeoutMs).
 * @param seq - The sequence.
 * @param window - The scan window.
 * @param now - The run time.
 * @returns The candidates, with data always set.
 */
async function* candidatesOf(
  store: Store,
  opts: Resolved,
  seq: SequenceDef,
  window: { from: Date; to: Date },
  now: Date,
): AsyncGenerator<Scanned> {
  if (seq.candidates) {
    const rows = await withTimeout(seq.candidates({ now, window }), opts.callbackTimeoutMs, "candidates timed out");
    for (const c of rows) {
      const raw: unknown = c.anchor;
      const anchor = raw instanceof Date || typeof raw === "string" || typeof raw === "number" ? new Date(raw) : null;
      const valid = typeof c.userId === "string" && c.userId !== "" && anchor && !Number.isNaN(anchor.getTime());
      yield valid
        ? { ...c, anchor: anchor as Date, data: c.data ?? {} }
        : { userId: String(c.userId), anchor: now, data: {}, invalid: true };
    }
    return;
  }
  // validateSequences guarantees start when candidates is absent.
  const start = seq.start as NonNullable<SequenceDef["start"]>;
  if (start.event === "signup") {
    const users = paged(
      (after) => store.listUsersCreated(window.from, window.to, after, PAGE),
      (u) => u.id,
    );
    for await (const u of users) yield { userId: u.id, anchor: u.createdAt, data: {} };
    return;
  }
  const field = start.kind === "first" ? "firstAt" : "lastAt";
  const rows = paged(
    (after) => store.listActivity(start.event, field, window.from, window.to, after, PAGE),
    (a) => a.key,
  );
  for await (const a of rows) yield { userId: a.userId, anchor: a[field], data: a.lastData ?? {} };
}

/** A stop function or stillEligible (the project's code) threw or timed out: that candidate is skipped "error". */
class UserCodeError extends Error {}

/**
 * Runs the project's code within the callback time limit, tagging what it throws so evaluate can tell it from a
 * database error.
 * @param f - The call.
 * @param ms - The time limit in milliseconds.
 * @returns Its value.
 */
async function userCode<T>(f: () => T | Promise<T>, ms: number): Promise<T> {
  try {
    return await withTimeout(Promise.resolve().then(f), ms, "timed out");
  } catch (err) {
    throw new UserCodeError(errorText(err));
  }
}

type Checked = { skip: SkipReason | null; user: NudgeUser | null };

/**
 * The checks of design section 7.5, cheapest first; the first that fails names the skip. The user is read only once
 * the already_sent checks pass, and an activity anchor is read again last, right before the send.
 * @param store - The store.
 * @param opts - The resolved options (dailyBudget, callbackTimeoutMs).
 * @param seq - The sequence.
 * @param c - The candidate.
 * @param stepIndex - The due step.
 * @param key - The send key of this step.
 * @param mode - The mode the send runs in.
 * @param now - The run time.
 * @returns The skip reason (null when the step may be sent) and the user, when it was read.
 */
async function check(
  store: Store,
  opts: Resolved,
  seq: SequenceDef,
  c: Candidate,
  stepIndex: number,
  key: string,
  mode: "live" | "dry_run",
  now: Date,
): Promise<Checked> {
  const step = seq.steps[stepIndex];
  const row = await store.findSend(key);
  // A failed retryable row with attempts left is reclaimed by the run, so it is not a skip.
  if (row && !(row.status === "failed" && row.retryable && row.attempts < MAX_ATTEMPTS))
    return { skip: "already_sent", user: null };
  if (await store.hasSendSince(seq.id, step.id, c.userId, mode, c.anchor)) return { skip: "already_sent", user: null };
  const user = await store.getUser(c.userId);
  const skip = (reason: SkipReason): Checked => ({ skip: reason, user });
  const marketing = step.category === "marketing";
  if (marketing && (await store.isUnsubscribed(c.userId, seq.id))) return skip("unsubscribed");
  for (const w of seq.stopWhen) {
    // A stop function needs the user; without one, no_recipient below skips the candidate anyway.
    if (typeof w === "function") {
      if (user && (await userCode(() => w({ ...c, user }), opts.callbackTimeoutMs))) return skip("stopped");
    } else {
      const activity = await store.getActivity(c.userId, w.event);
      if (activity && activity.lastAt > c.anchor) return skip("stopped");
    }
  }
  if (
    marketing &&
    (await store.countMarketingSentSince(c.userId, new Date(now.getTime() - DAY_MS))) >= opts.dailyBudget
  )
    return skip("budget");
  const stillEligible = seq.stillEligible;
  if (user && stillEligible && !(await userCode(() => stillEligible({ ...c, user }), opts.callbackTimeoutMs)))
    return skip("not_eligible");
  if (!user || user.banned || !user.email) return skip("no_recipient");
  const start = seq.start;
  if (start && start.event !== "signup") {
    // The scan may be minutes old: the person may have come back since, which moves the anchor.
    const activity = await store.getActivity(c.userId, start.event);
    const current = start.kind === "first" ? activity?.firstAt : activity?.lastAt;
    if (!current || seconds(current) !== seconds(c.anchor)) return skip("stopped");
  }
  return { skip: null, user };
}

/**
 * Evaluates one sequence at `now` without writing anything: each candidate with a due step, and why it would be skipped.
 * A sequence in mode "off" yields nothing. An anchor in the future or within 1s of now is skipped "unstable_anchor"
 * (its key would change every run), and a candidates() row with a bad userId or anchor is skipped "error", each with
 * one console.warn per call. A stop function or stillEligible that throws or times out skips that candidate "error",
 * with one console.error per call.
 * @param store - The store.
 * @param opts - The resolved options.
 * @param seq - The sequence.
 * @param now - The run time.
 * @returns The evaluated candidates.
 */
export async function* evaluate(store: Store, opts: Resolved, seq: SequenceDef, now: Date): AsyncGenerator<Evaluated> {
  const mode = (await store.getModes())[seq.id] ?? seq.mode;
  if (mode === "off") return;
  const said = new Set<string>();
  const once = (kind: "warn" | "error", text: string, tag = text) => {
    if (!said.has(tag)) console[kind](`[better-nudge] sequence ${seq.id}: ${text}`);
    said.add(tag);
  };
  for await (const { invalid, ...candidate } of candidatesOf(
    store,
    opts,
    seq,
    scanWindow(seq.steps, opts.graceMs, now),
    now,
  )) {
    const unstable = !invalid && candidate.anchor.getTime() > now.getTime() - UNSTABLE_MS;
    // An unstable anchor is never due yet, so it is reported against the first step; so is an invalid row.
    const due =
      invalid || unstable
        ? { index: 0, dueAt: new Date(candidate.anchor.getTime() + seq.steps[0].afterMs) }
        : dueStep(candidate.anchor, seq.steps, opts.graceMs, now);
    if (!due) continue;
    const key = sendKey(mode, seq.id, seq.steps[due.index].id, candidate.userId, candidate.anchor);
    let result: Checked;
    if (invalid) {
      once("warn", "candidates() returned an invalid row (userId must be a string, anchor a valid date)");
      result = { skip: "error", user: null };
    } else if (unstable) {
      once("warn", "candidates() returned an anchor in the future or within 1s of now; anchors must be stable");
      result = { skip: "unstable_anchor", user: null };
    } else {
      try {
        result = await check(store, opts, seq, candidate, due.index, key, mode, now);
      } catch (err) {
        if (!(err instanceof UserCodeError)) throw err;
        once(
          "error",
          `a stop condition or stillEligible threw for user ${candidate.userId}: ${err.message}`,
          "user-code",
        );
        result = { skip: "error", user: null };
      }
    }
    yield { seq, candidate, user: result.user, stepIndex: due.index, dueAt: due.dueAt, key, mode, skip: result.skip };
  }
}
