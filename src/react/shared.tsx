import {
  createContext,
  type DependencyList,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import type { Category, Duration, Mode, Plan, SendStatus } from "../types";
import { frLabels } from "./fr";
import { defaultLabels, type Labels } from "./labels";

// Hand-written wire shapes of the admin routes (src/endpoints/admin.ts). Dates arrive as JSON strings,
// though the inferred client types them as Date. tests/react.test.tsx checks that the real
// `createAuthClient({ plugins: [nudgeClient()] })` still fits NudgeAdminClient, so they cannot drift, and
// tests/exact-optional.test-d.ts checks the same under exactOptionalPropertyTypes.
type Result<T> = Promise<{
  data: T | null;
  error: {
    message?: string | undefined;
    status?: number | undefined;
    code?: string | undefined;
    /** The plugin's own sentence (`{ error, code }` body). */
    error?: string | undefined;
  } | null;
}>;
type When = string | Date;

export interface SequenceInfo {
  id: string;
  /** The sequence's `label` (default: its id). Optional: an older server does not send it. */
  label?: string | undefined;
  description?: string | undefined;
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
  /** Set for an organization sequence; the name is null once the organization is gone. */
  organizationId?: string | null | undefined;
  organizationName?: string | null | undefined;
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

/** The error of a nudge call: the server's sentence as `message`, its stable `code` and HTTP `status` when known. */
export class NudgeClientError extends Error {
  code: string | undefined;
  status: number | undefined;
  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = "NudgeClientError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Awaits a Better Auth client call and returns its data, or throws a NudgeClientError.
 * @param call - The pending call.
 * @returns The data.
 */
export async function unwrap<T>(call: Result<T>): Promise<T> {
  const { data, error } = await call;
  if (error || data === null)
    throw new NudgeClientError(
      error?.message || error?.error || `Request failed (${error?.status ?? "no data"})`,
      error?.code,
      error?.status,
    );
  return data;
}

/**
 * Turns an unknown error into its message.
 * @param err - The error.
 * @returns The message.
 */
/**
 * The organization an email was about, shown under its recipient; nothing for a person sequence.
 * @param id - The organization id (optional).
 * @param name - Its name, null once it is gone (optional).
 * @param l - The labels.
 * @returns The line, or null.
 */
export function OrganizationLine({
  id,
  name,
  l,
}: {
  id?: string | null | undefined;
  name?: string | null | undefined;
  l: Labels;
}) {
  const cx = useCx();
  if (!id) return null;
  return (
    <span className={cx("nudge-org")} title={`${l.organization}: ${id}`}>
      {name ?? l.organizationGone}
    </span>
  );
}

export const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

const asClientError = (err: unknown) =>
  err instanceof NudgeClientError ? err : new NudgeClientError(errorMessage(err));

/** What every headless hook returns, next to its actions. */
export interface NudgeQuery<T> {
  /** The last loaded data, kept while a reload runs; null before the first answer. */
  data: T | null;
  error: NudgeClientError | null;
  loading: boolean;
  /** Loads again. */
  reload: () => void;
}

/**
 * Loads data with `load()` whenever `deps` change or `reload()` is called, ignoring answers that arrive after a newer
 * load or unmount.
 * @param load - Returns the data, or throws.
 * @param deps - Reloads when one of these changes.
 * @returns The query, and `patch` to change loaded data in place.
 */
export function useQuery<T>(load: () => Promise<T>, deps: DependencyList) {
  const [state, setState] = useState<Omit<NudgeQuery<T>, "reload">>({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the caller lists what `load` reads.
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, error: null, loading: true }));
    load().then(
      (data) => live && setState({ data, error: null, loading: false }),
      (err) => live && setState((s) => ({ data: s.data, error: asClientError(err), loading: false })),
    );
    return () => {
      live = false;
    };
  }, [...deps, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const patch = useCallback(
    (fn: (data: T) => T) => setState((s) => (s.data === null ? s : { ...s, data: fn(s.data) })),
    [],
  );
  return { ...state, reload, patch };
}

/**
 * The `data-nudge-scheme` of a component's root, which the stylesheet keys its palette off.
 * @param colorScheme - The `colorScheme` prop (optional).
 * @returns "light" or "dark", or undefined for "system" (the stylesheet then reads the ancestors and the OS).
 */
export const schemeAttr = (colorScheme?: "light" | "dark" | "system") =>
  colorScheme === "light" || colorScheme === "dark" ? colorScheme : undefined;

const Unstyled = createContext(false);
/** @internal Tells the components below to drop their `nudge-` classes. */
export const UnstyledProvider = Unstyled.Provider;

/**
 * The class names of the components: as given, or none at all under `unstyled`.
 * @returns `cx(className)`.
 */
export function useCx() {
  const unstyled = useContext(Unstyled);
  return (className: string | false | null | undefined) => (unstyled || !className ? undefined : className);
}

/**
 * The labels of a component: French when the locale starts with "fr", English otherwise, then the overrides.
 * @param locale - The BCP 47 tag (optional).
 * @param labels - The overrides (optional).
 * @returns The labels.
 */
export const labelsFor = (locale?: string, labels?: Partial<Labels>): Labels => ({
  ...(locale?.toLowerCase().startsWith("fr") ? frLabels : defaultLabels),
  ...labels,
});

/**
 * Renders the loading, error and empty states, or the children once there is something to show.
 * @param query - The query.
 * @param l - The labels.
 * @param isEmpty - Whether the loaded data has nothing to show.
 * @param children - Renders the loaded data.
 * @returns The state message or the children.
 */
export function Loaded<T>({
  query,
  l,
  isEmpty,
  children,
}: {
  query: Omit<NudgeQuery<T>, "reload">;
  l: Labels;
  isEmpty: (data: T) => boolean;
  children: (data: T) => ReactNode;
}) {
  const cx = useCx();
  if (query.loading) return <p className={cx("nudge-note")}>{l.loading}</p>;
  if (query.error)
    return (
      <p className={cx("nudge-note nudge-note--error")} role="alert">
        {query.error.message}
      </p>
    );
  if (query.data === null || isEmpty(query.data)) return <p className={cx("nudge-note")}>{l.empty}</p>;
  return <>{children(query.data)}</>;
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

/**
 * Reads a step delay as a day of the sequence when it is a whole number of days ("5d" and "120h" are "Day 5"),
 * as is otherwise ("+30m", "+36h").
 * @param after - The step's delay.
 * @param day - The word for day ("Day", "Jour").
 * @returns The delay to show.
 */
export function delayLabel(after: Duration, day: string): string {
  const n = Number.parseFloat(after);
  const hours = n * ({ m: 1 / 60, h: 1, d: 24, w: 168 } as const)[after.slice(-1) as "m" | "h" | "d" | "w"];
  return hours >= 24 && Number.isInteger(hours / 24) ? `${day} ${hours / 24}` : `+${after}`;
}

/**
 * Loads the sequences once to show their labels instead of their ids; an id stays as is until they arrive.
 * @param client - The admin client.
 * @returns The loaded sequences (empty while loading or on error) and `name(id)`.
 */
export function useSequenceNames(client: NudgeAdminClient) {
  const { data } = useQuery(() => unwrap(client.nudge.admin.sequences()), [client]);
  const list = data?.sequences ?? [];
  return { list, name: (id: string) => list.find((s) => s.id === id)?.label ?? id };
}

/**
 * An unsubscribe scope and reason in words: "all" and "suppressed" by their label, a sequence by its name, and the
 * reasons the plugin writes by their label. Anything else (a reason passed by your code) shows as is.
 * @param l - The labels.
 * @param name - Turns a sequence id into its name.
 * @returns `scope(s)` and `reason(r)`.
 */
export function unsubscribeWords(l: Labels, name: (id: string) => string) {
  const reasons: Record<string, string> = {
    user: l.reasonUser,
    one_click: l.reasonOneClick,
    admin: l.reasonAdmin,
    bounce: l.reasonBounce,
    complaint: l.reasonComplaint,
  };
  return {
    scope: (s: string) => (s === "all" ? l.scopeAll : s === "suppressed" ? l.scopeSuppressed : name(s)),
    reason: (r: string | null) => (r === null ? "" : (reasons[r] ?? r)),
  };
}
