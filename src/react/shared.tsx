import {
  createContext,
  type DependencyList,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react";
import type { MarkedEmail } from "../marks";
import type { Category, Duration, Mode, Plan, SendStatus, StepPreview } from "../types";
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

/** A trigger as the admin shows it; `custom` for a stop function. */
export type RuleInfo = { kind: "first" | "last"; event: string } | { kind: "custom" };
/** One UTC day of a sequence's sends ("YYYY-MM-DD"). */
export interface DayInfo {
  date: string;
  /** False for a day the server could not count fully (its counts are 0); absent from an older server. */
  counted?: boolean | undefined;
  sent: number;
  dryRun: number;
  failed: number;
}
export interface StepInfo {
  id: string;
  after: Duration;
  category: Category;
  /** The step's sample values (its `preview` option). */
  preview?: StepPreview | undefined;
  /** The last 30 days, as the sequence's 30 day counts. */
  counts?: { sent30d: number; dryRun30d: number; failed30d: number } | undefined;
}
export interface SequenceInfo {
  id: string;
  /** The sequence's `label` (default: its id). Optional: an older server does not send it. */
  label?: string | undefined;
  description?: string | undefined;
  mode: Mode;
  source: "admin" | "config";
  scope?: "user" | "organization" | undefined;
  /** Null when the sequence reads `candidates()`. */
  start?: { kind: "first" | "last"; event: string } | null | undefined;
  stopWhen?: RuleInfo[] | undefined;
  stillEligible?: boolean | undefined;
  /** An organization sequence's recipient roles, or "custom" for a function. */
  recipients?: string[] | "custom" | undefined;
  steps: StepInfo[];
  /** 30 days are UTC days, today included. */
  counts: {
    sent30d: number;
    dryRun30d?: number | undefined;
    failed30d?: number | undefined;
  };
  /** The last 30 UTC days, oldest first, the last one the server's today; see `counted`. */
  daily?: DayInfo[] | undefined;
}
export interface SequencesInfo {
  sequences: SequenceInfo[];
  /** Unsubscribe rows of the last 30 days still in place (a resubscribe deletes its row). */
  unsubscribes30d?: number | undefined;
  sendToUnverified?: boolean | undefined;
  /** The `from` option. */
  from?: string | undefined;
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
  anchor?: When | undefined;
  sentAt?: When | null | undefined;
  providerId?: string | null | undefined;
  attempts?: number | undefined;
  /** False once the row may not be tried again. */
  retryable?: boolean | undefined;
  /** True for a row left `claimed` by a run that died mid-send. */
  stuck?: boolean | undefined;
  /** Set for an organization sequence; the name is null once the organization is gone. */
  organizationId?: string | null | undefined;
  organizationName?: string | null | undefined;
}
export interface UserInfo {
  user: { id: string; email: string; name: string | null; emailVerified?: boolean | undefined; createdAt: When };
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
  /** "0" leaves out `statusCounts` (a page change). */
  counts?: string;
}
export interface StepRef {
  sequence: string;
  /** The step id. */
  step: string;
  /** A real person whose data fills the template; without it, the sample values. */
  userId?: string;
  /** Overrides the step's sample values (ignored with userId). */
  sample?: {
    /** "" shows the template's fallback; leave it out for the step's own. */
    name?: string;
    /** Other fields of the recipient (`id` and `email` stay the admin's). */
    user?: Record<string, unknown>;
    data?: Record<string, unknown>;
    organization?: { name?: string; slug?: string };
  };
  /** The locale the template receives. */
  locale?: string;
  /** Also answer `marked`: where each value went (preview only). */
  marks?: boolean;
}
/** A rendered email. */
export interface EmailInfo {
  subject: string;
  html?: string | undefined;
  text?: string | undefined;
  /** The `from` option, and the address a real send would go to (the admin's for sample values). */
  from?: string | undefined;
  to?: string | undefined;
  /** With `marks`: where each value went, null for a field where they could not all be found. */
  marked?: MarkedEmail | undefined;
}
/** The sends of a filter, by status ("stuck" is part of "claimed"). */
export type StatusCounts = Record<SendStatus | "stuck", number>;

/** Any client with the nudge admin routes: `createAuthClient({ plugins: [nudgeClient()] })` fits. */
export interface NudgeAdminClient {
  nudge: {
    admin: {
      sequences: () => Result<SequencesInfo>;
      mode: (body: { sequence: string; mode: Mode }) => Result<{ ok: true }>;
      plan: () => Result<Plan>;
      sends: (args: {
        query: SendsQuery;
      }) => Result<{ rows: SendInfo[]; total: number; statusCounts?: StatusCounts | undefined }>;
      preview: (body: StepRef) => Result<EmailInfo>;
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
  /** Opens the Emails tab on a step; without it a step has no "Preview" (optional). */
  openEmail?: ((ref: { sequence: string; step: string }) => void) | undefined;
  /** The email the Emails tab shows first, "<sequence>.<step>" (optional). */
  email?: string | undefined;
  /** Called when the Emails tab shows another email, with its "<sequence>.<step>" (optional). */
  onEmailChange?: ((email: string) => void) | undefined;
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
    <span className={cx("nudge-org")} title={`${l.organization}${l.labelValueSeparator}${id}`}>
      {name ?? l.organizationGone}
    </span>
  );
}

/**
 * Turns an unknown error into its message.
 * @param err - The error.
 * @returns The message.
 */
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

/** The sequences and the plan, loaded once for every tab of the admin. */
export interface AdminData {
  sequences: NudgeQuery<SequencesInfo> & { setMode: (sequence: string, mode: Mode) => Promise<void> };
  /** Null in a view that does not need it. */
  plan: NudgeQuery<Plan> | null;
}
const AdminDataContext = createContext<AdminData | null>(null);
/** @internal Shares the loaded sequences and plan with the tabs below. */
export const AdminDataProvider = AdminDataContext.Provider;

/**
 * The sequences and plan the admin loaded once.
 * @returns The data, the sequences' `name(id)` and `step(sequence, step)` lookups.
 */
export function useAdminData() {
  const data = useContext(AdminDataContext);
  if (!data) throw new Error("better-nudge: a tab must be rendered inside NudgeAdmin or its standalone view");
  const list = data.sequences.data?.sequences ?? [];
  return {
    ...data,
    list,
    name: (id: string) => list.find((s) => s.id === id)?.label ?? id,
    find: (sequence: string, step: string) => {
      const seq = list.find((s) => s.id === sequence);
      return { seq, step: seq?.steps.find((st) => st.id === step) };
    },
  };
}

/**
 * The form of a label for a count: "one|other" labels by Intl.PluralRules, others as they are.
 * @param label - The label.
 * @param n - The count (optional).
 * @param locale - The BCP 47 tag of the plural rules (optional).
 * @returns The form.
 */
const pluralForm = (label: string, n: unknown, locale?: string) => {
  const [one, other] = label.split("|");
  return other !== undefined && typeof n === "number" && new Intl.PluralRules(locale).select(n) !== "one" ? other : one;
};

/**
 * Fills a label: picks the singular or plural form ("one|other"), then replaces each `{key}`.
 * @param label - The label.
 * @param values - The values; `n` picks the form (optional).
 * @param locale - The BCP 47 tag of the plural rules (optional).
 * @returns The text.
 */
export function fill(label: string, values: Record<string, string | number> = {}, locale?: string): string {
  return pluralForm(label, values.n, locale).replace(/\{(\w+)\}/g, (m, k: string) =>
    k in values ? String(values[k]) : m,
  );
}

/**
 * A label with its `{key}` values in bold, as React nodes.
 * @param label - The label.
 * @param values - The values; `n` picks the plural form.
 * @param locale - The BCP 47 tag of the plural rules (optional).
 * @returns The nodes.
 */
export function Fill({
  label,
  values,
  locale,
}: {
  label: string;
  values: Record<string, string | number>;
  locale?: string | undefined;
}) {
  // split() with a capture group: the odd parts are the keys.
  const parts = pluralForm(label, values.n, locale).split(/\{(\w+)\}/g);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 && part in values ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one label never move.
          <strong key={i}>{values[part]}</strong>
        ) : (
          part
        ),
      )}
    </>
  );
}

/**
 * How long a step waits, in words: "5 days", "36 hours", "5 jours".
 * @param after - The step's delay.
 * @param locale - The BCP 47 tag (optional).
 * @returns The duration.
 */
export function durationText(after: Duration, locale?: string): string {
  const unit = ({ m: "minute", h: "hour", d: "day", w: "week" } as const)[after.slice(-1) as "m" | "h" | "d" | "w"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "long" }).format(Number.parseFloat(after));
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
