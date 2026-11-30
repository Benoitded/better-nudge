import { parseDuration } from "../duration";
import { withTimeout } from "../render";
import { MAX_ATTEMPTS, type Owner, type SendRow, type Store } from "../store";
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
  NudgeOptions & { graceMs: number; appUrl: string; secret: string };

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
 * @returns The key: `mode:sequence:step:user:anchor`, or `mode:sequence:step:organization:user:anchor`.
 */
export function sendKey(
  mode: Exclude<Mode, "off">,
  seqId: string,
  stepId: string,
  userId: string,
  anchor: Date,
  organizationId?: string,
) {
  const who = organizationId === undefined ? userId : `${organizationId}:${userId}`;
  return `${mode}:${seqId}:${stepId}:${who}:${Math.floor(anchor.getTime() / 1000)}`;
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
      const valid = typeof id === "string" && id !== "" && anchor && !Number.isNaN(anchor.getTime());
      const data = (c.data as Record<string, unknown> | undefined) ?? {};
      if (!valid) return { userId: String(org ? "" : c.userId), anchor: now, data: {}, invalid: true };
      return org
        ? { userId: "", organizationId: id, anchor: anchor as Date, data }
        : { userId: id, anchor: anchor as Date, data };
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

/** What one page of candidates reads in batch before the per-candidate checks. */
interface Batch {
  sends: Map<string, SendRow>;
  users: Map<string, NudgeUser>;
  scopes: Map<string, Set<string>>;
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
 * The checks of design section 7.5, cheapest first; the first that fails names the skip. The send row, the user and
 * the unsubscribes come from the page's batch; an activity anchor is read again last, right before the send.
 * @param store - The store.
 * @param opts - The resolved options (dailyBudget, callbackTimeoutMs, canReceive, sendWindow).
 * @param seq - The sequence.
 * @param c - The candidate.
 * @param stepIndex - The due step.
 * @param key - The send key of this step.
 * @param mode - The mode the send runs in.
 * @param now - The run time.
 * @param batch - The page's batched reads.
 * @returns The skip reason (null when the step may be sent) and the user, null for already_sent.
 */
async function check(
  store: Store,
  opts: Resolved,
  seq: SequenceDef,
  c: Candidate & { organization?: NudgeOrganization },
  stepIndex: number,
  key: string,
  mode: "live" | "dry_run",
  now: Date,
  batch: Batch,
): Promise<Checked> {
  const step = seq.steps[stepIndex];
  if (taken(batch.sends.get(key))) return { skip: "already_sent", user: null };
  if (await store.hasSendSince(seq.id, step.id, c.userId, mode, c.anchor, c.organizationId))
    return { skip: "already_sent", user: null };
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
      const activity = await store.getActivity(ownerOf(c), w.event);
      if (activity && activity.lastAt > c.anchor) return skip("stopped");
    }
  }
  if (
    marketing &&
    (await store.countMarketingSentSince(c.userId, new Date(now.getTime() - DAY_MS))) >= opts.dailyBudget
  )
    return skip("budget");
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
  const start = seq.start;
  if (start && start.event !== "signup" && start.event !== "organization.created") {
    // The scan may be minutes old: the person may have come back since, which moves the anchor.
    const activity = await store.getActivity(ownerOf(c), start.event);
    const current = start.kind === "first" ? activity?.firstAt : activity?.lastAt;
    if (!current || seconds(current) !== seconds(c.anchor)) return skip("stopped");
  }
  // The batch was read at the start of the page, maybe minutes ago: an unsubscribe, a suppression or a ban since
  // then must still stop this send.
  const [latest, fresh] = await Promise.all([store.unsubscribedScopes([c.userId]), store.getUser(c.userId)]);
  const recent = latest.get(c.userId);
  if (recent?.has("suppressed")) return skip("suppressed");
  if (marketing && (recent?.has("all") || recent?.has(seq.id))) return skip("unsubscribed");
  if (!fresh || fresh.banned || !fresh.email) return { skip: "no_recipient", user: fresh };
  if (c.organizationId !== undefined) {
    // The organization may have been deleted, or the recipient may have left it or changed role, since the batch.
    const id = c.organizationId;
    const [orgs, members] = await Promise.all([store.getOrganizations([id]), store.listMembers([id])]);
    const current = orgs.get(id);
    if (!current || !(await recipientsOf(seq, current, members.get(id) ?? [], opts)).includes(c.userId))
      return { skip: "no_recipient", user: fresh };
  }
  return { skip: null, user: fresh };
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
 * one console.warn per call. A stop function, stillEligible, canReceive or timeZone that throws or times out skips that
 * candidate "error", with one console.error per call. Candidates come in pages of 500: each page reads its send rows,
 * users and unsubscribes in batch, then runs the remaining checks one candidate at a time, as each row is taken.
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
      const { userId, anchor, organizationId } = candidate;
      const key = sendKey(mode, seq.id, seq.steps[due.index].id, userId, anchor, organizationId);
      const pre: SkipReason | undefined = noRecipient ? "no_recipient" : recipientError ? "error" : undefined;
      return [{ candidate, organization: organization ?? null, due, key, invalid, unstable, pre, recipientError }];
    });
    const checked = rows.filter((r) => !r.invalid && !r.unstable && !r.pre);
    const sends = await store.findSends(checked.map((r) => r.key));
    // Users and unsubscribes are read only for the rows the send keys leave due.
    const ids = checked.filter((r) => !taken(sends.get(r.key))).map((r) => r.candidate.userId);
    const [users, scopes] = await Promise.all([store.getUsers(ids), store.unsubscribedScopes(ids)]);
    const batch: Batch = { sends, users, scopes };
    for (const { candidate, organization, due, key, invalid, unstable, pre, recipientError } of rows) {
      let result: Checked;
      if (recipientError) {
        once("error", `recipients threw for organization ${candidate.organizationId}: ${recipientError}`, "recipients");
        result = { skip: "error", user: null };
      } else if (pre) {
        result = { skip: pre, user: null };
      } else if (invalid) {
        once("warn", "candidates() returned an invalid row (userId must be a string, anchor a valid date)");
        result = { skip: "error", user: null };
      } else if (unstable) {
        once("warn", "candidates() returned an anchor in the future or within 1s of now; anchors must be stable");
        result = { skip: "unstable_anchor", user: null };
      } else {
        try {
          result = await check(
            store,
            opts,
            seq,
            organization ? { ...candidate, organization } : candidate,
            due.index,
            key,
            mode,
            now,
            batch,
          );
        } catch (err) {
          if (!(err instanceof UserCodeError)) throw err;
          once(
            "error",
            `a stop condition, stillEligible, canReceive, timeZone or recipients threw for user ${candidate.userId}: ${err.message}`,
            "user-code",
          );
          result = { skip: "error", user: null };
        }
      }
      yield {
        seq,
        candidate,
        user: result.user,
        organization,
        stepIndex: due.index,
        dueAt: due.dueAt,
        key,
        mode,
        skip: result.skip,
      };
    }
  }
}
