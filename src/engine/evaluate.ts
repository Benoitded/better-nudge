import { retentionMs } from "../define";
import { parseDuration } from "../duration";
import { withTimeout } from "../render";
import { type Activity, activityKey, MAX_ATTEMPTS, type Owner, type SendRow, type Store } from "../store";
import type {
  Candidate,
  Mode,
  NudgeMember,
  NudgeOptions,
  NudgeOrganization,
  NudgeUser,
  SequenceDef,
  SkipReason,
} from "../types";
import { dueStep, scanWindow } from "./due";

export type Resolved = Required<
  Pick<NudgeOptions, "dailyBudget" | "maxPerRun" | "maxRunMs" | "sendTimeoutMs" | "callbackTimeoutMs">
> &
  NudgeOptions & { graceMs: number; appUrl: string; secret: string; retentionMs: number | null };

export interface Evaluated {
  seq: SequenceDef;
  candidate: Candidate;
  /** Set for rows that get past the already_sent checks; null otherwise or when the user no longer exists. */
  user: NudgeUser | null;
  /** The organization of an organization sequence (null otherwise, or when it no longer exists). */
  organization: NudgeOrganization | null;
  stepIndex: number;
  dueAt: Date;
  key: string;
  mode: "live" | "dry_run";
  skip: SkipReason | null;
}

const PAGE = 500;
/** A ref is part of the send key, which providers send as an HTTP header: printable ASCII, 1 to 128 characters. */
const MAX_REF = 128;
const REF_RE = new RegExp(`^[\\x21-\\x7e]{1,${MAX_REF}}$`);
const DAY_MS = 86_400_000;
const UNSTABLE_MS = 1000;

/**
 * Fills the option defaults the engine relies on.
 * @param options - The nudge options.
 * @param appUrl - The resolved app URL.
 * @param secret - The key of the links in emails (default: `options.secret`, optional).
 * @returns The options with grace in milliseconds, dailyBudget 1, maxPerRun 200, maxRunMs 240000, sendTimeoutMs and
 * callbackTimeoutMs 30000 by default.
 * @throws Error when there is no link key at all.
 */
export function resolveOptions(options: NudgeOptions, appUrl: string, secret = options.secret): Resolved {
  if (!secret) throw new Error("nudge has no link secret");
  return {
    ...options,
    dailyBudget: options.dailyBudget ?? 1,
    maxPerRun: options.maxPerRun ?? 200,
    maxRunMs: options.maxRunMs ?? 240_000,
    sendTimeoutMs: options.sendTimeoutMs ?? 30000,
    callbackTimeoutMs: options.callbackTimeoutMs ?? 30000,
    graceMs: parseDuration(options.grace ?? "48h"),
    retentionMs: retentionMs(options),
    appUrl,
    secret,
  };
}

/**
 * The idempotency key of one send. The anchor is in whole seconds: some databases truncate milliseconds.
 * @param mode - The mode the send runs in.
 * @param seqId - The sequence id.
 * @param stepId - The step id (never its index: inserting a step must not change the keys of the others).
 * @param userId - The user id (the recipient).
 * @param anchor - The candidate's anchor.
 * @param organizationId - The organization, for an organization sequence (optional).
 * @param ref - The object the email is about, from candidates() (optional).
 * @returns The key: `mode:sequence:step:user:anchor`, or `mode:sequence:step:organization:user:anchor`, with
 * `:ref` after the user when there is one (keys without a ref never change).
 */
export function sendKey(
  mode: Exclude<Mode, "off">,
  seqId: string,
  stepId: string,
  userId: string,
  anchor: Date,
  organizationId?: string,
  ref?: string,
) {
  const who = organizationId === undefined ? userId : `${organizationId}:${userId}`;
  const about = ref === undefined ? who : `${who}:${ref}`;
  return `${mode}:${seqId}:${stepId}:${about}:${Math.floor(anchor.getTime() / 1000)}`;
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
 * @returns The pages.
 */
async function* paged<T>(fetch: (after: string | null) => Promise<T[]>, cursor: (row: T) => string) {
  let after: string | null = null;
  for (;;) {
    const page = await fetch(after);
    yield page;
    if (page.length < PAGE) return;
    after = cursor(page[page.length - 1]);
  }
}

type Scanned = Candidate & {
  data: Record<string, unknown>;
  invalid?: true;
  organization?: NudgeOrganization;
  /** An organization that is gone or has no recipient. */
  noRecipient?: true;
  /** What `recipients` threw. */
  recipientError?: string;
};

/** Whose activity a candidate's triggers read: the organization in an organization sequence, the person otherwise. */
const ownerOf = (c: Candidate): Owner =>
  c.organizationId === undefined ? c.userId : { organizationId: c.organizationId };

/**
 * The candidates of a sequence whose anchor may fall in the window (custom candidates() may return more).
 * A custom row whose userId is not a non-empty string, or whose anchor is not a valid date, comes back `invalid`
 * (its anchor set to now); a string or number anchor is turned into a Date.
 * @param store - The store.
 * @param opts - The resolved options (callbackTimeoutMs).
 * @param seq - The sequence.
 * @param window - The scan window.
 * @param now - The run time.
 * @returns The candidates, with data always set, in pages of 500 at most.
 */
async function* candidatesOf(
  store: Store,
  opts: Resolved,
  seq: SequenceDef,
  window: { from: Date; to: Date },
  now: Date,
): AsyncGenerator<Scanned[]> {
  const org = seq.scope === "organization";
  if (seq.candidates) {
    // Rows are checked by hand below: whatever the declared type, a project may return anything.
    const rows: Array<Record<string, unknown>> = await withTimeout(
      seq.candidates({ now, window }) as Promise<never[]>,
      opts.callbackTimeoutMs,
      "candidates timed out",
    );
    const scanned = rows.map((c): Scanned => {
      const raw: unknown = c.anchor;
      const anchor = raw instanceof Date || typeof raw === "string" || typeof raw === "number" ? new Date(raw) : null;
      // An organization row names its organization; its recipients are filled in later, by expand.
      const id = org ? c.organizationId : c.userId;
      const ref = c.ref;
      const validRef = ref === undefined || (typeof ref === "string" && REF_RE.test(ref));
      const valid = typeof id === "string" && id !== "" && anchor && !Number.isNaN(anchor.getTime()) && validRef;
      const data = (c.data as Record<string, unknown> | undefined) ?? {};
      if (!valid) return { userId: String(org ? "" : c.userId), anchor: now, data: {}, invalid: true };
      const about = ref === undefined ? {} : { ref: ref as string };
      return org
        ? { userId: "", organizationId: id, ...about, anchor: anchor as Date, data }
        : { userId: id, ...about, anchor: anchor as Date, data };
    });
    for (let i = 0; i < scanned.length; i += PAGE) yield scanned.slice(i, i + PAGE);
    return;
  }
  // validateSequences guarantees start when candidates is absent.
  const start = seq.start as NonNullable<SequenceDef["start"]>;
  if (start.event === "organization.created") {
    const orgs = paged(
      (after) => store.listOrganizationsCreated(window.from, window.to, after, PAGE),
      (o) => o.id,
    );
    for await (const page of orgs)
      yield page.map((o) => ({ userId: "", organizationId: o.id, anchor: new Date(o.createdAt), data: {} }));
    return;
  }
  if (start.event === "signup") {
    const users = paged(
      (after) => store.listUsersCreated(window.from, window.to, after, PAGE),
      (u) => u.id,
    );
    for await (const page of users) yield page.map((u) => ({ userId: u.id, anchor: u.createdAt, data: {} }));
    return;
  }
  const field = start.kind === "first" ? "firstAt" : "lastAt";
  const rows = paged(
    (after) => store.listActivity(start.event, field, window.from, window.to, after, PAGE),
    (a) => a.key,
  );
  // The same event name may be recorded for people and for organizations: keep the rows of this sequence's scope.
  for await (const page of rows)
    yield page.flatMap((a): Scanned[] => {
      const base = { anchor: a[field], data: a.lastData ?? {} };
      if (org) return a.organizationId ? [{ ...base, userId: "", organizationId: a.organizationId }] : [];
      return a.userId ? [{ ...base, userId: a.userId }] : [];
    });
}

/**
 * True when a send window, `from` included and `to` excluded, contains an hour; `from > to` wraps midnight.
 * @param w - The window.
 * @param hour - The local hour, 0 to 23.
 * @returns Whether the hour is inside.
 */
export const inSendWindow = (w: { from: number; to: number }, hour: number) =>
  w.from < w.to ? hour >= w.from && hour < w.to : hour >= w.from || hour < w.to;

/**
 * The hour of a date in a time zone, falling back to another zone when the first is unknown.
 * @param at - The date.
 * @param timeZone - The zone to try first (optional).
 * @param fallback - The zone used when the first is missing or unknown (validated at startup).
 * @returns The hour, 0 to 23.
 */
function hourIn(at: Date, timeZone: string | undefined, fallback: string): number {
  // A fixed locale and the hour part alone: the server's default may write "06 h", "06 Uhr" or other digits.
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: zone, numberingSystem: "latn" });
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = format(timeZone ?? fallback);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    formatter = format(fallback);
  }
  return Number(formatter.formatToParts(at).find((p) => p.type === "hour")?.value);
}

/** A row the run reclaims (failed, retryable, attempts left) is not already sent; any other row is. */
const taken = (row: SendRow | undefined) =>
  row !== undefined && !(row.status === "failed" && row.retryable && row.attempts < MAX_ATTEMPTS);

/**
 * Rows checked on one batched read. Past CHUNK_MS since that read (measured with the monotonic `performance.now()`),
 * the checks stop and, before a row is sent, the rows left are checked again on a new read.
 */
const CHUNK = 50;
const CHUNK_MS = 5000;

/** What a chunk of rows reads in batch before its checks. */
interface Batch {
  users: Map<string, NudgeUser>;
  scopes: Map<string, Set<string>>;
  /** This sequence's sends to these users created after the oldest anchor of the chunk that may have left (see `sendsSince`). */
  since: Map<string, SendRow[]>;
  /** The activity rows the stop conditions read, by activity key. */
  activity: Map<string, Activity>;
  /** Marketing emails sent to each user in the last 24h, plus the ones this chunk lets through (live). */
  budget: Map<string, number>;
  /** `step:organization:user:ref` of the rows this chunk lets through: their send is created after their anchor. */
  passed: Set<string>;
  /** `step:organization:user` of the same rows: a row without a ref counts every send of the person, as across runs. */
  passedAny: Set<string>;
}

/** What the rows that pass their checks read again right before they are sent. */
interface Fresh {
  users: Map<string, NudgeUser>;
  scopes: Map<string, Set<string>>;
  /** The start activity of an activity sequence and the stop conditions' activity, by activity key. */
  activity: Map<string, Activity>;
  organizations: Map<string, NudgeOrganization>;
  members: Map<string, NudgeMember[]>;
}

type Checkable = Candidate & { organization?: NudgeOrganization };

/** The activity key of a candidate's event: whose activity, as `ownerOf` says. */
const keyOf = (c: Candidate, event: string) => activityKey(ownerOf(c), event);

/** The start event of a sequence when it is read from nudgeActivity (not signup, not organization.created). */
const activityStart = (seq: SequenceDef) => {
  const start = seq.start;
  return start && start.event !== "signup" && start.event !== "organization.created" ? start : undefined;
};

/** The events of a sequence's declarative stop conditions (`on("paid")`), read from nudgeActivity. */
const stopEvents = (seq: SequenceDef) => seq.stopWhen.flatMap((w) => (typeof w === "function" ? [] : [w.event]));

/**
 * Reads in batch what the checks of a chunk of rows need: users, unsubscribes, this sequence's recent sends to them,
 * the stop conditions' activity and the daily budget.
 * @param store - The store.
 * @param seq - The sequence.
 * @param mode - The mode the sends run in.
 * @param rows - The candidates and their due step.
 * @param now - The run time.
 * @returns The batch.
 */
async function readBatch(
  store: Store,
  seq: SequenceDef,
  mode: "live" | "dry_run",
  rows: Array<{ candidate: Candidate; stepIndex: number }>,
  now: Date,
): Promise<Batch> {
  const ids = rows.map((r) => r.candidate.userId);
  const oldest = new Date(Math.min(...rows.map((r) => r.candidate.anchor.getTime())));
  const events = stopEvents(seq);
  const keys = rows.flatMap((r) => events.map((e) => keyOf(r.candidate, e)));
  const marketing = rows.some((r) => seq.steps[r.stepIndex].category === "marketing");
  const [users, scopes, sends, activity, budget] = await Promise.all([
    store.getUsers(ids),
    store.unsubscribedScopes(ids),
    store.sendsSince(seq.id, mode, ids, oldest),
    keys.length ? store.findActivities(keys) : new Map<string, Activity>(),
    marketing ? store.countMarketingSentSince(ids, new Date(now.getTime() - DAY_MS)) : new Map<string, number>(),
  ]);
  const since = new Map<string, SendRow[]>();
  for (const s of sends) since.set(s.userId, [...(since.get(s.userId) ?? []), s]);
  return { users, scopes, since, activity, budget, passed: new Set(), passedAny: new Set() };
}

/**
 * Reads again, in one batch, what may have changed since the checks of these rows: unsubscribes, users, the start
 * and stop conditions' activity and, in an organization sequence, the organizations and their members.
 * @param store - The store.
 * @param seq - The sequence.
 * @param rows - The candidates that passed their checks and are not sent yet.
 * @returns The fresh reads.
 */
async function readFresh(store: Store, seq: SequenceDef, rows: Candidate[]): Promise<Fresh> {
  const ids = rows.map((c) => c.userId);
  const start = activityStart(seq);
  const events = [...(start ? [start.event] : []), ...stopEvents(seq)];
  const orgIds = rows.flatMap((c) => (c.organizationId === undefined ? [] : [c.organizationId]));
  const [scopes, users, activity, organizations, members] = await Promise.all([
    store.unsubscribedScopes(ids),
    store.getUsers(ids),
    events.length
      ? store.findActivities(rows.flatMap((c) => events.map((e) => keyOf(c, e))))
      : new Map<string, Activity>(),
    orgIds.length ? store.getOrganizations(orgIds) : new Map<string, NudgeOrganization>(),
    orgIds.length ? store.listMembers(orgIds) : new Map<string, NudgeMember[]>(),
  ]);
  return { users, scopes, activity, organizations, members };
}

/** Project code (a stop function, stillEligible, canReceive, timeZone) threw or timed out: the candidate is skipped "error". */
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
 * The checks of design section 7.5, cheapest first; the first that fails names the skip. Everything comes from the
 * chunk's batch; a row that passes is counted in the batch (its budget, its send) for the rows after it, and is then
 * re-checked by `recheck` right before it is sent.
 * @param opts - The resolved options (dailyBudget, callbackTimeoutMs, canReceive, sendWindow).
 * @param seq - The sequence.
 * @param c - The candidate.
 * @param stepIndex - The due step.
 * @param mode - The mode the send runs in.
 * @param now - The run time.
 * @param batch - The chunk's batched reads.
 * @returns The skip reason (null when the step may be sent) and the user, null for already_sent.
 */
async function check(
  opts: Resolved,
  seq: SequenceDef,
  c: Checkable,
  stepIndex: number,
  mode: "live" | "dry_run",
  now: Date,
  batch: Batch,
): Promise<Checked> {
  const step = seq.steps[stepIndex];
  // Catches an anchor that candidates() derives from now, which changes the key on every run.
  const anyKey = `${step.id}:${c.organizationId ?? ""}:${c.userId}`;
  const sentKey = `${anyKey}:${c.ref ?? ""}`;
  const sentSince = (batch.since.get(c.userId) ?? []).some(
    (s) =>
      s.step === step.id &&
      (c.organizationId === undefined || s.organizationId === c.organizationId) &&
      // With a ref, only that object's sends count: another invoice of the same person has its own emails.
      (c.ref === undefined || s.ref === c.ref) &&
      new Date(s.createdAt).getTime() > c.anchor.getTime(),
  );
  const passedHere = c.ref === undefined ? batch.passedAny.has(anyKey) : batch.passed.has(sentKey);
  if (sentSince || passedHere) return { skip: "already_sent", user: null };
  const user = batch.users.get(c.userId) ?? null;
  const skip = (reason: SkipReason): Checked => ({ skip: reason, user });
  const scopes = batch.scopes.get(c.userId);
  // A suppressed address (bounce, complaint) gets nothing, transactional included; "all" only stops marketing.
  if (scopes?.has("suppressed")) return skip("suppressed");
  const marketing = step.category === "marketing";
  if (marketing && (scopes?.has("all") || scopes?.has(seq.id))) return skip("unsubscribed");
  // Transactional steps ignore this rule: a "confirm your email" reminder must reach an unverified address.
  if (marketing && user && !opts.sendToUnverified && !user.emailVerified) return skip("unverified");
  for (const w of seq.stopWhen) {
    // A stop function needs the user; without one, no_recipient below skips the candidate anyway.
    if (typeof w === "function") {
      if (user && (await userCode(() => w({ ...c, user }), opts.callbackTimeoutMs))) return skip("stopped");
    } else {
      const activity = batch.activity.get(keyOf(c, w.event));
      if (activity && activity.lastAt > c.anchor) return skip("stopped");
    }
  }
  const budget = batch.budget.get(c.userId) ?? 0;
  if (marketing && budget >= opts.dailyBudget) return skip("budget");
  const { canReceive, sendWindow } = opts;
  const context = { sequence: seq.id, category: step.category };
  if (user && canReceive && !(await userCode(() => canReceive(user, context), opts.callbackTimeoutMs)))
    return skip("not_eligible");
  const stillEligible = seq.stillEligible;
  if (user && stillEligible && !(await userCode(() => stillEligible({ ...c, user }), opts.callbackTimeoutMs)))
    return skip("not_eligible");
  if (!user || user.banned || !user.email) return skip("no_recipient");
  if (sendWindow) {
    const zone = sendWindow.timeZone && (await userCode(() => sendWindow.timeZone?.(user), opts.callbackTimeoutMs));
    // Nothing is claimed outside the window: the next run inside it sends, while the step is still in grace.
    if (!inSendWindow(sendWindow, hourIn(now, zone, sendWindow.defaultTimeZone ?? "UTC"))) return skip("outside_hours");
  }
  // Counted as if sent, for the rows after it in this chunk: when it is not sent after all, a later row of the same
  // person is held back until the next run, never sent twice or over budget.
  batch.passed.add(sentKey);
  batch.passedAny.add(anyKey);
  if (marketing && mode === "live") batch.budget.set(c.userId, budget + 1);
  return { skip: null, user };
}

/**
 * The last checks of a row that passed `check`, on data read again after it: the start activity (the person may have
 * come back, which moves the anchor), the stop conditions' activity, unsubscribes, suppression, the user (its address
 * still verified for a marketing step), and the organization and its members.
 * @param opts - The resolved options (callbackTimeoutMs, sendToUnverified).
 * @param seq - The sequence.
 * @param c - The candidate.
 * @param step - The due step.
 * @param fresh - The reads made after the checks.
 * @returns The skip reason (null when the step may be sent) and the fresh user.
 */
async function recheck(
  opts: Resolved,
  seq: SequenceDef,
  c: Checkable,
  step: SequenceDef["steps"][number],
  fresh: Fresh,
): Promise<Checked> {
  const latest = fresh.users.get(c.userId) ?? null;
  const start = activityStart(seq);
  if (start) {
    const activity = fresh.activity.get(keyOf(c, start.event));
    const current = start.kind === "first" ? activity?.firstAt : activity?.lastAt;
    if (!current || seconds(current) !== seconds(c.anchor)) return { skip: "stopped", user: latest };
  }
  for (const event of stopEvents(seq)) {
    const activity = fresh.activity.get(keyOf(c, event));
    if (activity && activity.lastAt > c.anchor) return { skip: "stopped", user: latest };
  }
  const recent = fresh.scopes.get(c.userId);
  if (recent?.has("suppressed")) return { skip: "suppressed", user: latest };
  const marketing = step.category === "marketing";
  if (marketing && (recent?.has("all") || recent?.has(seq.id))) return { skip: "unsubscribed", user: latest };
  if (marketing && latest && !opts.sendToUnverified && !latest.emailVerified)
    return { skip: "unverified", user: latest };
  if (!latest || latest.banned || !latest.email) return { skip: "no_recipient", user: latest };
  if (c.organizationId !== undefined) {
    // The organization may have been deleted, or the recipient may have left it or changed role, since the checks.
    const current = fresh.organizations.get(c.organizationId);
    if (
      !current ||
      !(await recipientsOf(seq, current, fresh.members.get(c.organizationId) ?? [], opts)).includes(c.userId)
    )
      return { skip: "no_recipient", user: latest };
  }
  return { skip: null, user: latest };
}

/**
 * The user ids an organization sequence sends to, for one organization.
 * @param seq - The sequence (its `recipients`, default ["owner"]).
 * @param organization - The organization.
 * @param members - Its members.
 * @param opts - The resolved options (callbackTimeoutMs).
 * @returns The ids, each once.
 * @throws UserCodeError when a `recipients` function throws or times out.
 */
async function recipientsOf(
  seq: SequenceDef,
  organization: NudgeOrganization,
  members: NudgeMember[],
  opts: Resolved,
): Promise<string[]> {
  const r = seq.recipients ?? ["owner"];
  if (typeof r === "function") {
    const ids = await userCode(() => r(organization, members), opts.callbackTimeoutMs);
    return [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && id !== ""))];
  }
  // Better Auth stores several roles comma-separated: "owner,admin".
  const ids = members.filter((m) => m.role.split(",").some((role) => r.includes(role.trim()))).map((m) => m.userId);
  return [...new Set(ids)];
}

/**
 * Turns a page of organization candidates into one row per recipient, reading the organizations and their members
 * in batch. A gone organization or one without recipients stays one row, `noRecipient`; a `recipients` function
 * that throws leaves one row with `recipientError`.
 * @param store - The store.
 * @param opts - The resolved options.
 * @param seq - The organization sequence.
 * @param page - The candidates, `userId` empty.
 * @returns The rows, `userId` the recipient and `organization` set.
 */
async function expand(store: Store, opts: Resolved, seq: SequenceDef, page: Scanned[]): Promise<Scanned[]> {
  const ids = page.flatMap((c) => (c.invalid || c.organizationId === undefined ? [] : [c.organizationId]));
  const [orgs, members] = await Promise.all([store.getOrganizations(ids), store.listMembers(ids)]);
  const out: Scanned[] = [];
  for (const c of page) {
    const organization = c.organizationId === undefined ? undefined : orgs.get(c.organizationId);
    if (c.invalid || !organization) {
      out.push(c.invalid ? c : { ...c, noRecipient: true });
      continue;
    }
    let recipients: string[];
    try {
      recipients = await recipientsOf(seq, organization, members.get(organization.id) ?? [], opts);
    } catch (err) {
      if (!(err instanceof UserCodeError)) throw err;
      out.push({ ...c, organization, recipientError: err.message });
      continue;
    }
    if (recipients.length === 0) out.push({ ...c, organization, noRecipient: true });
    for (const userId of recipients) out.push({ ...c, userId, organization });
  }
  return out;
}

/**
 * Evaluates one sequence at `now` without writing anything: each candidate with a due step, and why it would be skipped.
 * A sequence in mode "off" yields nothing. An anchor in the future or within 1s of now is skipped "unstable_anchor"
 * (its key would change every run), and a candidates() row with a bad userId or anchor is skipped "error", each with
 * one console.warn per call. A stop function, stillEligible, canReceive, timeZone or recipients function that throws or
 * times out skips that candidate "error", with one console.error per call. Candidates come in pages of 500; each page
 * reads its send rows in one batch, then its rows are checked in chunks of 50 (fewer once 5s have passed), each chunk
 * on one batched read. The rows of a chunk that pass are read again in one batch right after its checks, then yielded
 * one at a time, as each row is taken. Once 5s have passed since the chunk's read, the rows not yielded yet are checked
 * again (callbacks included) on a new read: at its re-check, each row stands on data and callbacks at most 5s old and
 * at most 49 sends old, except the first row of a chunk, whose own checks may take longer. A key yielded to be sent is
 * not checked again in the same call: a candidates() row that comes back later is "already_sent".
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
  // The keys this call yielded to be sent: a retryable failure is retried by the next run, never twice in one.
  const attempted = new Set<string>();
  const once = (kind: "warn" | "error", text: string, tag = text) => {
    if (!said.has(tag)) console[kind](`[better-nudge] sequence ${seq.id}: ${text}`);
    said.add(tag);
  };
  const guarded = async (userId: string, f: () => Promise<Checked>): Promise<Checked> => {
    try {
      return await f();
    } catch (err) {
      if (!(err instanceof UserCodeError)) throw err;
      once(
        "error",
        `a stop condition, stillEligible, canReceive, timeZone or recipients threw for user ${userId}: ${err.message}`,
        "user-code",
      );
      return { skip: "error", user: null };
    }
  };
  for await (const scanned of candidatesOf(store, opts, seq, scanWindow(seq.steps, opts.graceMs, now), now)) {
    // Only the candidates with a due step need their recipients: the organizations of the others are never read.
    const isDue = (c: Scanned) =>
      c.invalid ||
      c.anchor.getTime() > now.getTime() - UNSTABLE_MS ||
      dueStep(c.anchor, seq.steps, opts.graceMs, now) !== null;
    const page = seq.scope === "organization" ? await expand(store, opts, seq, scanned.filter(isDue)) : scanned;
    const rows = page.flatMap(({ invalid, noRecipient, recipientError, organization, ...candidate }) => {
      const unstable = !invalid && candidate.anchor.getTime() > now.getTime() - UNSTABLE_MS;
      // An unstable anchor is never due yet, so it is reported against the first step; so is an invalid row.
      const due =
        invalid || unstable
          ? { index: 0, dueAt: new Date(candidate.anchor.getTime() + seq.steps[0].afterMs) }
          : dueStep(candidate.anchor, seq.steps, opts.graceMs, now);
      if (!due) return [];
      const { userId, anchor, organizationId, ref } = candidate;
      const key = sendKey(mode, seq.id, seq.steps[due.index].id, userId, anchor, organizationId, ref);
      const pre: SkipReason | undefined = noRecipient ? "no_recipient" : recipientError ? "error" : undefined;
      return [{ candidate, organization: organization ?? null, due, key, invalid, unstable, pre, recipientError }];
    });
    type Row = (typeof rows)[number];
    const sends = await store.findSends(rows.filter((r) => !r.invalid && !r.unstable && !r.pre).map((r) => r.key));
    // The rows that go through the checks: the others are settled without them.
    const ready = (r: Row) => !r.invalid && !r.unstable && !r.pre && !taken(sends.get(r.key)) && !attempted.has(r.key);
    const withOrganization = (r: Row): Checkable =>
      r.organization ? { ...r.candidate, organization: r.organization } : r.candidate;
    const settle = async (r: Row, batch: Batch | null): Promise<Checked> => {
      if (r.recipientError) {
        once(
          "error",
          `recipients threw for organization ${r.candidate.organizationId}: ${r.recipientError}`,
          "recipients",
        );
        return { skip: "error", user: null };
      }
      if (r.pre) return { skip: r.pre, user: null };
      if (r.invalid) {
        once(
          "warn",
          `candidates() returned an invalid row (userId must be a string, anchor a valid date, ref 1 to ${MAX_REF} printable ASCII characters)`,
        );
        return { skip: "error", user: null };
      }
      if (r.unstable) {
        once("warn", "candidates() returned an anchor in the future or within 1s of now; anchors must be stable");
        return { skip: "unstable_anchor", user: null };
      }
      if (!ready(r)) return { skip: "already_sent", user: null };
      return guarded(r.candidate.userId, () =>
        check(opts, seq, withOrganization(r), r.due.index, mode, now, batch as Batch),
      );
    };
    for (let i = 0; i < rows.length; ) {
      // The checks of the next CHUNK rows that need them, on one batched read.
      const next = rows.slice(i).filter(ready).slice(0, CHUNK);
      const readAt = performance.now();
      const batch = next.length
        ? await readBatch(
            store,
            seq,
            mode,
            next.map((r) => ({ candidate: r.candidate, stepIndex: r.due.index })),
            now,
          )
        : null;
      const done: Array<{ index: number; row: Row; result: Checked }> = [];
      let checked = 0;
      let first = -1;
      for (; i < rows.length; i++) {
        const row = rows[i];
        if (ready(row)) {
          // Past CHUNK_MS (slow project callbacks) the rest of the chunk waits for a newer read; one row at least.
          if (checked === next.length || (checked > 0 && performance.now() - readAt >= CHUNK_MS)) break;
          if (checked === 0) first = i;
          checked++;
        }
        done.push({ index: i, row, result: await settle(row, batch) });
      }
      // Right before the sends, the rows that passed are read again in one batch.
      let fresh: Fresh | null = null;
      for (const [k, { index, row, result }] of done.entries()) {
        let final = result;
        if (result.skip === null) {
          // Past CHUNK_MS since the chunk's read (the sends before took it), this row and the ones after it are checked
          // again on a new read. Never the first row checked: its own callbacks may be what takes that long.
          if (index !== first && performance.now() - readAt >= CHUNK_MS) {
            i = index;
            break;
          }
          fresh ??= await readFresh(
            store,
            seq,
            done.slice(k).flatMap((d) => (d.result.skip === null ? [d.row.candidate] : [])),
          );
          const latest = fresh;
          final = await guarded(row.candidate.userId, () =>
            recheck(opts, seq, withOrganization(row), seq.steps[row.due.index], latest),
          );
          if (final.skip === null) attempted.add(row.key);
        }
        yield {
          seq,
          candidate: row.candidate,
          user: final.user,
          organization: row.organization,
          stepIndex: row.due.index,
          dueAt: row.due.dueAt,
          key: row.key,
          mode,
          skip: final.skip,
        };
      }
    }
  }
}
