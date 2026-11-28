import { type DependencyList, type ReactNode, useCallback, useEffect, useState } from "react";
import type { Category, Duration, Mode, Plan, SendStatus } from "../types";
import type { Labels } from "./labels";

// Hand-written wire shapes of the admin routes (src/endpoints/admin.ts). Dates arrive as JSON strings,
// though the inferred client types them as Date. tests/react.test.tsx checks that the real
// `createAuthClient({ plugins: [nudgeClient()] })` still fits NudgeAdminClient, so they cannot drift, and
// tests/exact-optional.test-d.ts checks the same under exactOptionalPropertyTypes.
type Result<T> = Promise<{
  data: T | null;
  error: { message?: string | undefined; status?: number | undefined } | null;
}>;
type When = string | Date;

export interface SequenceInfo {
  id: string;
  mode: Mode;
  source: "admin" | "config";
  steps: { id: string; after: Duration; category: Category }[];
  counts: { sent7d: number; sent30d: number; dryRun7d: number; failed7d: number };
}
export interface SendInfo {
  id: string;
  userId: string;
  sequence: string;
  /** The step id. */
  step: string;
  status: SendStatus;
  to: string;
  subject: string;
  error?: string | null | undefined;
  createdAt: When;
  /** True for a row left `claimed` by a run that died mid-send. */
  stuck?: boolean | undefined;
}
export interface UserInfo {
  user: { id: string; email: string; name: string | null; createdAt: When };
  sends: SendInfo[];
  unsubscribes: { scope: string; reason: string | null; createdAt: When }[];
}
export interface PreferencesInfo {
  all: boolean;
  suppressed: boolean;
  canResubscribe: boolean;
  sequences: { id: string; label: string; description?: string | undefined; subscribed: boolean }[];
}
export interface SendsQuery {
  sequence?: string;
  status?: string;
  to?: string;
  offset?: string;
  limit?: string;
}
export interface StepRef {
  sequence: string;
  /** The step id. */
  step: string;
  userId?: string;
}

/** Any client with the nudge admin routes: `createAuthClient({ plugins: [nudgeClient()] })` fits. */
export interface NudgeAdminClient {
  nudge: {
    admin: {
      sequences: () => Result<{ sequences: SequenceInfo[] }>;
      mode: (body: { sequence: string; mode: Mode }) => Result<{ ok: true }>;
      plan: () => Result<Plan>;
      sends: (args: { query: SendsQuery }) => Result<{ rows: SendInfo[]; total: number }>;
      preview: (body: StepRef) => Result<{ subject: string; html?: string | undefined; text?: string | undefined }>;
      testSend: (body: StepRef) => Result<{ ok: true; id?: string | undefined }>;
      user: (args: { query: { email: string } }) => Result<UserInfo>;
      unsubscribe: (body: { userId: string; scope: string; subscribed: boolean }) => Result<{ ok: true }>;
    };
  };
}

/** Any client with the preferences routes: `createAuthClient({ plugins: [nudgeClient()] })` fits. */
export interface NudgePreferencesClient {
  nudge: {
    // The inferred client requires the query argument, so the component always passes one (empty when signed in).
    preferences: ((args: { query: { t?: string } }) => Result<PreferencesInfo>) & {
      update: (
        body: { scope: string; subscribed: boolean },
        opts?: { query?: { t?: string } },
      ) => Result<PreferencesInfo>;
    };
  };
}

/** What every tab receives. */
export interface TabProps {
  client: NudgeAdminClient;
  l: Labels;
  now: Date;
  /** The BCP 47 tag dates and relative times are formatted with (undefined: the browser's). */
  locale: string | undefined;
}

/**
 * Awaits a Better Auth client call and returns its data, or throws its error message.
 * @param call - The pending call.
 * @returns The data.
 */
export async function unwrap<T>(call: Result<T>): Promise<T> {
  const { data, error } = await call;
  if (error || data === null) throw new Error(error?.message || `Request failed (${error?.status ?? "no data"})`);
  return data;
}

/**
 * Turns an unknown error into its message.
 * @param err - The error.
 * @returns The message.
 */
export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

type Load<T> = { state: "loading" } | { state: "error"; error: string } | { state: "ready"; data: T };

/**
 * Loads data with `load()` whenever `deps` change, ignoring answers that arrive after a newer load or unmount.
 * @param load - Returns the data, or throws.
 * @param deps - Reloads when one of these changes.
 * @returns The load state and a setter to patch loaded data in place.
 */
export function useLoad<T>(load: () => Promise<T>, deps: DependencyList) {
  const [result, setResult] = useState<Load<T>>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setResult({ state: "loading" });
    load().then(
      (data) => live && setResult({ state: "ready", data }),
      (err) => live && setResult({ state: "error", error: errorMessage(err) }),
    );
    return () => {
      live = false;
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: the caller lists what `load` reads.
  }, deps);
  const patch = useCallback(
    (fn: (data: T) => T) => setResult((r) => (r.state === "ready" ? { state: "ready", data: fn(r.data) } : r)),
    [],
  );
  return [result, patch] as const;
}

/**
 * Renders the loading, error and empty states, or the children once there is something to show.
 * @param result - The load state.
 * @param l - The labels.
 * @param isEmpty - Whether the loaded data has nothing to show.
 * @param children - Renders the loaded data.
 * @returns The state message or the children.
 */
export function Loaded<T>({
  result,
  l,
  isEmpty,
  children,
}: {
  result: Load<T>;
  l: Labels;
  isEmpty: (data: T) => boolean;
  children: (data: T) => ReactNode;
}) {
  if (result.state === "loading") return <p className="nudge-note">{l.loading}</p>;
  if (result.state === "error")
    return (
      <p className="nudge-note nudge-note--error" role="alert">
        {result.error}
      </p>
    );
  if (isEmpty(result.data)) return <p className="nudge-note">{l.empty}</p>;
  return <>{children(result.data)}</>;
}

/**
 * Formats how long ago (or in how long) a date is, relative to `now`, with Intl: "3 hours ago", "il y a 3 heures".
 * @param date - The date.
 * @param now - The reference date.
 * @param locale - The BCP 47 tag (optional, default the browser's).
 * @param justNow - What under a minute reads (default "just now", optional; Intl only has "now").
 * @returns The relative time.
 */
export function ago(date: When, now: Date, locale?: string, justNow = "just now"): string {
  const m = Math.round((new Date(date).getTime() - now.getTime()) / 60_000);
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "always" });
  const abs = Math.abs(m);
  if (abs < 1) return justNow;
  if (abs < 60) return rtf.format(m, "minute");
  if (abs < 48 * 60) return rtf.format(Math.trunc(m / 60), "hour");
  return rtf.format(Math.trunc(m / 1440), "day");
}
