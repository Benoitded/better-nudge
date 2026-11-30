import { useRef, useState } from "react";
import type { Mode, Preferences } from "../types";
import {
  type NudgeAdminClient,
  NudgeClientError,
  type NudgePreferencesClient,
  type NudgeQuery,
  type SendsQuery,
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
 * The next run, read only: the emails due and, per sequence, why the others are skipped.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @returns The query.
 */
export function useNudgePlan(client: NudgeAdminClient) {
  return strip(useQuery(() => unwrap(client.nudge.admin.plan()), [client]));
}

/** The filters of `useNudgeSends`. */
export interface NudgeSendsFilters {
  sequence?: string | undefined;
  /** "claimed", "sent", "failed" or "dry_run". */
  status?: string | undefined;
  /** The recipient address. */
  to?: string | undefined;
  /** Rows to skip (default 0). */
  offset?: number | undefined;
  /** Rows per page, 1 to 200 (default 50). */
  limit?: number | undefined;
}

/**
 * The send history, newest first; loads again whenever a filter changes.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @param filters - Sequence, status, recipient and paging (optional).
 * @returns The query; `data` is `{ rows, total }`.
 */
export function useNudgeSends(client: NudgeAdminClient, filters: NudgeSendsFilters = {}) {
  const { sequence, status, to, offset = 0, limit = 50 } = filters;
  return strip(
    useQuery(() => {
      const query: SendsQuery = { offset: String(offset), limit: String(limit) };
      if (sequence) query.sequence = sequence;
      if (status) query.status = status;
      if (to) query.to = to;
      return unwrap(client.nudge.admin.sends({ query }));
    }, [client, sequence, status, to, offset, limit]),
  );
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
 * One email rendered for the signed-in admin (or for `userId`'s data), and a test send to the admin.
 * @param client - A Better Auth client with `nudgeClient()`.
 * @param ref - The sequence and step ids, and a user whose data fills the template (optional).
 * @returns The query (`data` is `{ subject, html?, text? }`) and `sendTest()`.
 */
export function useNudgeEmailPreview(client: NudgeAdminClient, ref: StepRef) {
  const { sequence, step, userId } = ref;
  const body: StepRef = userId === undefined ? { sequence, step } : { sequence, step, userId };
  const q = useQuery(() => unwrap(client.nudge.admin.preview(body)), [client, sequence, step, userId]);
  return { ...strip(q), sendTest: () => unwrap(client.nudge.admin.testSend(body)) };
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
