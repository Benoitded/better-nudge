import { useRef, useState } from "react";
import type { Mode, Plan, Preferences } from "../types";
import {
  type NudgeAdminClient,
  NudgeClientError,
  type NudgePreferencesClient,
  type NudgeQuery,
  type SendsQuery,
  type SequenceInfo,
  type StatusCounts,
  type StepInfo,
  type StepRef,
  unwrap,
  useQuery,
} from "./shared";

// The headless layer: no markup, no CSS. The components of better-nudge/react are built on these same hooks. Every
// action returns a promise that rejects with a NudgeClientError (message, code, status) when the server refuses.

const strip = <T>({ data, error, loading, reload }: NudgeQuery<T>): NudgeQuery<T> => ({
  data,
  error,
  loading,
  reload,
});

/**
 * The sequences, with their mode, steps and counts; `setMode` updates `data` once the server accepts.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @returns The query, `setMode(sequence, mode)`, `preview(ref)` and `sendTest(ref)`.
 */
export function useNudgeSequences(client: NudgeAdminClient) {
  const q = useQuery(() => unwrap(client.nudge.admin.sequences()), [client]);
  return {
    ...strip(q),
    setMode: async (sequence: string, mode: Mode) => {
      await unwrap(client.nudge.admin.mode({ sequence, mode }));
      q.patch((d) => ({
        sequences: d.sequences.map((s) => (s.id === sequence ? { ...s, mode, source: "admin" as const } : s)),
      }));
    },
    preview: (ref: StepRef) => unwrap(client.nudge.admin.preview(ref)),
    sendTest: (ref: StepRef) => unwrap(client.nudge.admin.testSend(ref)),
  };
}

/**
 * The plan, loaded only while `enabled` (the admin turns it on once a tab shows it). It evaluates every sequence, so
 * a `reload()` while one loads waits for it and loads once more, however many reloads came in between.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @param enabled - Whether to load it.
 * @returns The query; `data` stays null while disabled.
 * @internal
 */
export function usePlanQuery(client: NudgeAdminClient, enabled: boolean): NudgeQuery<Plan> {
  const busy = useRef(false);
  const again = useRef(false);
  const reloadRef = useRef<() => void>(() => {});
  const q = useQuery(async () => {
    if (!enabled) return null as unknown as Plan;
    busy.current = true;
    try {
      return await unwrap(client.nudge.admin.plan());
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        reloadRef.current();
      }
    }
  }, [client, enabled]);
  reloadRef.current = q.reload;
  return {
    ...strip(q),
    loading: enabled && q.loading,
    reload: () => {
      if (busy.current) again.current = true;
      else q.reload();
    },
  };
}

/**
 * The next run, read only: the emails due and, per sequence, why the others are skipped. A `reload()` while it loads
 * loads once more after it, never several plans at once.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @returns The query.
 */
export function useNudgePlan(client: NudgeAdminClient) {
  return usePlanQuery(client, true);
}

/** The filters of `useNudgeSends`. */
export interface NudgeSendsFilters {
  sequence?: string | undefined;
  /** "claimed", "sent", "failed", "dry_run", or "stuck" (claimed rows a run left mid-send). */
  status?: string | undefined;
  /** Part of the recipient address. */
  to?: string | undefined;
  /** Rows to skip (default 0). */
  offset?: number | undefined;
  /** Rows per page, 1 to 200 (default 50). */
  limit?: number | undefined;
}

/**
 * The send history, newest first; loads again whenever a filter changes. The status counts depend on the sequence and
 * the address only: a page or status change reuses the ones already loaded (`counts: "0"`); `reload()` counts again.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @param filters - Sequence, status, recipient and paging (optional).
 * @returns The query (`data` is `{ rows, total, statusCounts }`, `statusCounts` being what each status would list
 * with the other filters) and `suppress(userId)`.
 */
export function useNudgeSends(client: NudgeAdminClient, filters: NudgeSendsFilters = {}) {
  const { sequence, status, to, offset = 0, limit = 50 } = filters;
  const countsKey = JSON.stringify([sequence ?? "", to ?? ""]);
  const held = useRef<{ client: NudgeAdminClient; key: string; counts: StatusCounts } | null>(null);
  const q = useQuery(async () => {
    const query: SendsQuery = { offset: String(offset), limit: String(limit) };
    if (sequence) query.sequence = sequence;
    if (status) query.status = status;
    if (to) query.to = to;
    const have = held.current?.client === client && held.current.key === countsKey ? held.current.counts : null;
    if (have) query.counts = "0";
    const out = await unwrap(client.nudge.admin.sends({ query }));
    if (out.statusCounts) held.current = { client, key: countsKey, counts: out.statusCounts };
    return have ? { ...out, statusCounts: out.statusCounts ?? have } : out;
  }, [client, sequence, status, to, offset, limit]);
  return {
    ...strip(q),
    reload: () => {
      held.current = null;
      q.reload();
    },
    /** Suppresses the address of a send's recipient (by user id): nothing is sent to it again. */
    suppress: async (userId: string) => {
      await unwrap(client.nudge.admin.unsubscribe({ userId, scope: "suppressed", subscribed: false }));
    },
  };
}

/**
 * One person, looked up by email: who they are, their unsubscribes and their last 100 sends. Each action reloads
 * the person once the server accepts it, and rejects with code `PERSON_NOT_LOADED` (sending nothing) while a lookup
 * loads, after it fails, or when `data` is not the person `email` names.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @returns The query (`data` null until `lookup`), the `email` looked up, `lookup(email)`, `unsubscribe(scope?)`
 * ("all" by default), `resubscribe(scope)` and `suppress()`.
 */
export function useNudgePerson(client: NudgeAdminClient) {
  const [email, setEmail] = useState("");
  const q = useQuery(
    () => (email ? unwrap(client.nudge.admin.user({ query: { email } })) : Promise.resolve(null)),
    [client, email],
  );
  const act = async (scope: string, subscribed: boolean) => {
    // `data` still holds the previous person while a new lookup loads or after it fails: never act on them.
    const user = q.data?.user;
    if (!user || q.loading || q.error || user.email.toLowerCase() !== email.toLowerCase())
      throw new NudgeClientError("the person looked up is not loaded: look them up again", "PERSON_NOT_LOADED");
    await unwrap(client.nudge.admin.unsubscribe({ userId: user.id, scope, subscribed }));
    q.reload();
  };
  return {
    ...strip(q),
    email,
    lookup: (next: string) => {
      const trimmed = next.trim();
      if (trimmed === email) q.reload();
      else setEmail(trimmed);
    },
    unsubscribe: (scope = "all") => act(scope, false),
    resubscribe: (scope: string) => act(scope, true),
    suppress: () => act("suppressed", false),
  };
}

/**
 * One email rendered with the step's sample values (or `sample`, or a real person's data with `userId`), and a test
 * send to the admin with the same inputs. Loads again when any input changes.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @param ref - The sequence and step ids, and optionally `userId`, `sample`, `locale` and `marks` (where each value
 * went, for highlighting them).
 * @returns The query (`data` is `{ subject, html?, text?, from, to, marked? }`) and `sendTest()`.
 */
export function useNudgeEmailPreview(client: NudgeAdminClient, ref: StepRef) {
  const body = Object.fromEntries(Object.entries(ref).filter(([, v]) => v !== undefined)) as StepRef;
  const { marks: _, ...test } = body;
  const key = JSON.stringify(body);
  // `key` stands for the body: a new object each render, the same request.
  const q = useQuery(() => unwrap(client.nudge.admin.preview(body)), [client, key]);
  return { ...strip(q), sendTest: () => unwrap(client.nudge.admin.testSend(test)) };
}

/** One step email of a sequence, as the Emails tab lists them. */
export interface NudgeEmailEntry {
  /** "<sequence>.<step>", the `?email=` of the Emails tab. */
  key: string;
  sequence: SequenceInfo;
  step: StepInfo;
}

/**
 * Every step email of every sequence, in order.
 * @param sequences - The sequences.
 * @returns The emails.
 */
export const emailsOf = (sequences: SequenceInfo[]): NudgeEmailEntry[] =>
  sequences.flatMap((sequence) => sequence.steps.map((step) => ({ key: `${sequence.id}.${step.id}`, sequence, step })));

/**
 * Every email of the sequences: each step with its sequence, its sample values and its 30 day counts. Render one
 * with `useNudgeEmailPreview`.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @returns The query; `data` is `{ emails }`.
 */
export function useNudgeEmails(client: NudgeAdminClient) {
  return strip(
    useQuery(async () => ({ emails: emailsOf((await unwrap(client.nudge.admin.sequences())).sequences) }), [client]),
  );
}

// One switch of the preferences: "all", or a sequence id.
const switchOf = (d: Preferences, scope: string) =>
  scope === "all" ? d.all : d.sequences.find((s) => s.id === scope)?.subscribed;
const withSwitch = (d: Preferences, scope: string, on: boolean): Preferences =>
  scope === "all"
    ? { ...d, all: on }
    : { ...d, sequences: d.sequences.map((s) => (s.id === scope ? { ...s, subscribed: on } : s)) };

/**
 * The preferences of the signed-in person, or of the person an email link's token names. `update` flips the switch in
 * `data` at once, then replaces `data` with the server's answer, unless a later update's answer already did; on a
 * refusal it puts the switch back (unless something later changed it) and rejects. `updating` is true until the
 * latest update returns.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @param options - `token`: the `?t=` of an email link, which may only unsubscribe (optional).
 * @returns The query, `update(scope, subscribed)` and `updating`.
 */
export function useNudgePreferences(client: NudgePreferencesClient, options: { token?: string | undefined } = {}) {
  const { token } = options;
  const query = token === undefined ? undefined : { query: { t: token } };
  const q = useQuery(() => unwrap(client.nudge.preferences(query ?? { query: {} })), [client, token]);
  const [updating, setUpdating] = useState(false);
  // Answers can arrive out of order: one only replaces `data` when no later update has already done so.
  const issued = useRef(0);
  const applied = useRef(0);
  return {
    ...strip(q),
    updating,
    update: async (scope: string, subscribed: boolean) => {
      const id = ++issued.current;
      setUpdating(true);
      // Read from this render: React may run a state updater only later, after the request has failed.
      const before = q.data ? switchOf(q.data, scope) : undefined;
      q.patch((d) => withSwitch(d, scope, subscribed));
      try {
        const next = await unwrap(
          query
            ? client.nudge.preferences.update({ scope, subscribed }, query)
            : client.nudge.preferences.update({ scope, subscribed }),
        );
        if (id > applied.current) {
          applied.current = id;
          q.patch(() => next);
        }
        return next;
      } catch (err) {
        // A later answer already holds the server's truth; otherwise undo this flip if it is still the one shown.
        if (id > applied.current && before !== undefined)
          q.patch((d) => (switchOf(d, scope) === subscribed ? withSwitch(d, scope, before) : d));
        throw err;
      } finally {
        if (id === issued.current) setUpdating(false);
      }
    },
  };
}
