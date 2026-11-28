import { parseDuration } from "../duration";
import { MAX_ATTEMPTS, type Store } from "../store";
import type { Candidate, Mode, NudgeOptions, NudgeUser, SequenceDef, SkipReason } from "../types";
import { dueStep, scanWindow } from "./due";

export type Resolved = Required<Pick<NudgeOptions, "dailyBudget" | "maxPerRun" | "sendTimeoutMs">> &
  NudgeOptions & { graceMs: number; appUrl: string };

export interface Evaluated {
  seq: SequenceDef;
  candidate: Candidate;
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
 * @returns The options with grace in milliseconds, dailyBudget 1, maxPerRun 200 and sendTimeoutMs 30000 by default.
 */
export function resolveOptions(options: NudgeOptions, appUrl: string): Resolved {
  return {
    ...options,
    dailyBudget: options.dailyBudget ?? 1,
    maxPerRun: options.maxPerRun ?? 200,
    sendTimeoutMs: options.sendTimeoutMs ?? 30000,
    graceMs: parseDuration(options.grace ?? "48h"),
    appUrl,
  };
}

/**
 * The idempotency key of one send. The anchor is in whole seconds: some databases truncate milliseconds.
 * @param mode - The mode the send runs in.
 * @param seqId - The sequence id.
 * @param stepIndex - The step index.
 * @param userId - The user id.
 * @param anchor - The candidate's anchor.
 * @returns The key.
 */
export function sendKey(mode: Exclude<Mode, "off">, seqId: string, stepIndex: number, userId: string, anchor: Date) {
  return `${mode}:${seqId}:${stepIndex}:${userId}:${Math.floor(anchor.getTime() / 1000)}`;
}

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

/**
 * The candidates of a sequence whose anchor may fall in the window (custom candidates() may return more).
 * @param store - The store.
 * @param seq - The sequence.
 * @param window - The scan window.
 * @param now - The run time.
 * @returns The candidates, with data always set.
 */
async function* candidatesOf(store: Store, seq: SequenceDef, window: { from: Date; to: Date }, now: Date) {
  if (seq.candidates) {
    for (const c of await seq.candidates({ now, window })) yield { ...c, data: c.data ?? {} };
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

/** A stop function or stillEligible (the project's code) threw: that candidate is skipped "error", not the sequence. */
class UserCodeError extends Error {}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Runs the project's code, tagging what it throws so evaluate can tell it from a database error.
 * @param f - The call.
 * @returns Its value.
 */
async function userCode<T>(f: () => T | Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (err) {
    throw new UserCodeError(message(err));
  }
}

/**
 * The checks of design section 7.5, cheapest first; the first that fails names the skip.
 * @param store - The store.
 * @param opts - The resolved options (dailyBudget).
 * @param seq - The sequence.
 * @param c - The candidate.
 * @param user - The candidate's user, or null when it no longer exists.
 * @param stepIndex - The due step.
 * @param key - The send key of this step.
 * @param now - The run time.
 * @returns The skip reason, or null when the step may be sent.
 */
async function check(
  store: Store,
  opts: Resolved,
  seq: SequenceDef,
  c: Candidate,
  user: NudgeUser | null,
  stepIndex: number,
  key: string,
  now: Date,
): Promise<SkipReason | null> {
  const row = await store.findSend(key);
  // A failed retryable row with attempts left is reclaimed by the run, so it is not a skip.
  if (row && !(row.status === "failed" && row.retryable && row.attempts < MAX_ATTEMPTS)) return "already_sent";
  const marketing = seq.steps[stepIndex].category === "marketing";
  if (marketing && (await store.isUnsubscribed(c.userId, seq.id))) return "unsubscribed";
  for (const w of seq.stopWhen) {
    // A stop function needs the user; without one, no_recipient below skips the candidate anyway.
    if (typeof w === "function") {
      if (user && (await userCode(() => w({ ...c, user })))) return "stopped";
    } else {
      const activity = await store.getActivity(c.userId, w.event);
      if (activity && activity.lastAt > c.anchor) return "stopped";
    }
  }
  if (
    marketing &&
    (await store.countMarketingSentSince(c.userId, new Date(now.getTime() - DAY_MS))) >= opts.dailyBudget
  )
    return "budget";
  const stillEligible = seq.stillEligible;
  if (user && stillEligible && !(await userCode(() => stillEligible({ ...c, user })))) return "not_eligible";
  if (!user || user.banned || !user.email) return "no_recipient";
  return null;
}

/**
 * Evaluates one sequence at `now` without writing anything: each candidate with a due step, and why it would be skipped.
 * A sequence in mode "off" yields nothing. An anchor in the future or within 1s of now is skipped "unstable_anchor"
 * (its key would change every run), with one console.warn per call. A stop function or stillEligible that throws
 * skips that candidate "error", with one console.error per call.
 * @param store - The store.
 * @param opts - The resolved options.
 * @param seq - The sequence.
 * @param now - The run time.
 * @returns The evaluated candidates.
 */
export async function* evaluate(store: Store, opts: Resolved, seq: SequenceDef, now: Date): AsyncGenerator<Evaluated> {
  const mode = (await store.getModes())[seq.id] ?? seq.mode;
  if (mode === "off") return;
  let warned = false;
  let erred = false;
  for await (const candidate of candidatesOf(store, seq, scanWindow(seq.steps, opts.graceMs, now), now)) {
    const unstable = candidate.anchor.getTime() > now.getTime() - UNSTABLE_MS;
    // An unstable anchor is never due yet, so it is reported against the first step.
    const due = unstable
      ? { index: 0, dueAt: new Date(candidate.anchor.getTime() + seq.steps[0].afterMs) }
      : dueStep(candidate.anchor, seq.steps, opts.graceMs, now);
    if (!due) continue;
    const user = await store.getUser(candidate.userId);
    const key = sendKey(mode, seq.id, due.index, candidate.userId, candidate.anchor);
    let skip: SkipReason | null;
    if (unstable) {
      if (!warned)
        console.warn(
          `[better-nudge] sequence ${seq.id}: candidates() returned an anchor in the future or within 1s of now; anchors must be stable`,
        );
      warned = true;
      skip = "unstable_anchor";
    } else {
      try {
        skip = await check(store, opts, seq, candidate, user, due.index, key, now);
      } catch (err) {
        if (!(err instanceof UserCodeError)) throw err;
        if (!erred)
          console.error(
            `[better-nudge] sequence ${seq.id}: a stop condition or stillEligible threw for user ${candidate.userId}: ${err.message}`,
          );
        erred = true;
        skip = "error";
      }
    }
    yield { seq, candidate, user, stepIndex: due.index, dueAt: due.dueAt, key, mode, skip };
  }
}
