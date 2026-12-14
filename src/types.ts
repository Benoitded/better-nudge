import type { InferOptionSchema } from "better-auth/types";
import type { nudgeSchema } from "./schema";
import type { Activity, SendRow } from "./store";

export type Duration = `${number}${"m" | "h" | "d" | "w"}`;
export type Category = "marketing" | "transactional";
export type Mode = "off" | "dry_run" | "live";
export type SendStatus = "claimed" | "sent" | "failed" | "dry_run";
export type SkipReason =
  | "already_sent"
  | "unsubscribed"
  | "stopped"
  | "budget"
  | "not_eligible"
  | "no_recipient"
  | "unstable_anchor"
  | "suppressed"
  | "outside_hours"
  | "unverified"
  | "error";

export interface NudgeUser {
  id: string;
  email: string;
  name?: string | null;
  emailVerified: boolean;
  createdAt: Date;
  banned?: boolean | null;
  role?: string | null;
  [k: string]: unknown;
}
/** An organization of Better Auth's organization plugin, as stored (its own extra fields included). */
export interface NudgeOrganization {
  id: string;
  name: string;
  slug: string;
  createdAt: Date;
  [k: string]: unknown;
}
/** A member row of Better Auth's organization plugin; `role` may hold several roles, comma-separated. */
export interface NudgeMember {
  id: string;
  organizationId: string;
  userId: string;
  role: string;
  createdAt: Date;
  [k: string]: unknown;
}
export interface EmailContent {
  subject: string;
  html?: string;
  text?: string;
  react?: unknown;
  replyTo?: string;
  tags?: Record<string, string>;
}
export interface TemplateContext<D = Record<string, unknown>> {
  /** The recipient. */
  user: NudgeUser;
  /** The organization the email is about, for an organization sequence (a sample one in admin previews). */
  organization?: NudgeOrganization;
  /** The candidate's data; partial because a preview or an older row may lack a field. */
  data: Partial<D>;
  /** Aborted when the template times out. */
  signal: AbortSignal;
  sequence: string;
  /** The step id. */
  step: string;
  anchor: Date;
  locale?: string;
  unsubscribeUrl?: string;
  appUrl: string;
}
export type Template<D = Record<string, unknown>> = (ctx: TemplateContext<D>) => EmailContent | Promise<EmailContent>;

export interface Trigger {
  kind: "first" | "last";
  event: string;
}
export interface Candidate {
  /** The recipient; for an organization sequence, one of the organization's recipients. */
  userId: string;
  /** Set for an organization sequence. */
  organizationId?: string;
  /** The object the email is about, from candidates() (see CandidateInput). */
  ref?: string;
  anchor: Date;
  data?: Record<string, unknown>;
}
/** A row returned by `candidates` in a person sequence. */
export interface CandidateInput {
  userId: string;
  /**
   * The object the email is about (an invoice, a cart), when one person may have several at once: each ref gets its
   * own emails. Part of the send key, so keep it stable. Without it, a step sent to the person after this anchor
   * counts for every row of theirs.
   */
  ref?: string;
  anchor: Date | string | number;
  data?: Record<string, unknown>;
}
/** A row returned by `candidates` in an organization sequence: the recipients come from `recipients`. */
export interface OrganizationCandidateInput {
  organizationId: string;
  /**
   * The object the email is about (an invoice, a cart), when one person may have several at once: each ref gets its
   * own emails. Part of the send key, so keep it stable. Without it, a step sent to the person after this anchor
   * counts for every row of theirs.
   */
  ref?: string;
  anchor: Date | string | number;
  data?: Record<string, unknown>;
}
export type StopFn = (
  c: Candidate & { user: NudgeUser; organization?: NudgeOrganization },
) => boolean | Promise<boolean>;
/**
 * Who receives an organization sequence: member roles (a member matches when one of its comma-separated roles is
 * listed), or a function returning user ids.
 */
export type Recipients =
  | string[]
  | ((organization: NudgeOrganization, members: NudgeMember[]) => string[] | Promise<string[]>);
type CandidatesFn<T> = (args: { now: Date; window: { from: Date; to: Date } }) => Promise<T[]>;

export interface StepDef {
  /** Stable id, part of the send key. */
  id: string;
  after: Duration;
  /** @internal */
  afterMs: number;
  template: Template;
  category: Category;
  preview?: StepPreview;
}
/**
 * The sample values the admin renders a step with (its preview, its playground and "Send test"), each one editable
 * there. Without them the preview uses the admin's own name and an empty `data`.
 */
export interface StepPreview {
  /** The recipient's `user.name`. */
  name?: string;
  /**
   * Other fields of the recipient, for templates that read the app's own user fields (`ctx.user.prenom`): `{ prenom:
   * "Camille" }`. The playground offers one input per string, labelled by `labels`. `id` and `email` stay the admin's.
   */
  user?: Record<string, unknown>;
  /** The `locale` the template receives (default: the `locale` option for the admin). */
  locale?: string;
  /** The template's `data`: list every field the template reads, the playground offers one input per string. */
  data?: Record<string, unknown>;
  /**
   * The playground's label for a field of `data` or `user`, by key: `{ city: "City of the search" }`. Without one the
   * key is shown in words (`trialEnds` reads "Trial ends").
   */
  labels?: Record<string, string>;
  /** The organization of an organization sequence (default name "Sample organization", slug "sample"). */
  organization?: { name?: string; slug?: string };
}
export interface SequenceDef {
  id: string;
  /** "user" (default): one email per person. "organization": one email per recipient of each organization. */
  scope: "user" | "organization";
  /** Organization sequences only (default `["owner"]`). */
  recipients?: Recipients;
  /** Shown to people on the preferences page (default: the id). */
  label?: string;
  description?: string;
  start?: Trigger;
  /** May return the anchor as a Date, an ISO string or a timestamp; invalid rows are skipped "error". */
  candidates?: CandidatesFn<CandidateInput> | CandidatesFn<OrganizationCandidateInput>;
  steps: StepDef[];
  stopWhen: Array<Trigger | StopFn>;
  stillEligible?: StopFn;
  mode: Mode;
}

export interface OutgoingEmail {
  from: string;
  to: string;
  subject: string;
  html?: string;
  text?: string;
  replyTo?: string;
  tags?: Record<string, string>;
  headers: Record<string, string>;
  idempotencyKey: string;
}
/** What `send` receives next to the email. */
export interface SendContext {
  /** Aborted when the send times out (the email may still have left: it is never retried). */
  signal: AbortSignal;
}
export interface NudgeOptions {
  /**
   * Signs the links in emails (32+ characters). Default: a key derived from Better Auth's own secret, so rotating
   * `BETTER_AUTH_SECRET` then invalidates the links already sent; set this to keep them across a rotation.
   */
  secret?: string;
  /**
   * Also send marketing steps to addresses Better Auth has not verified (default false: they are skipped
   * "unverified"). Transactional steps ignore this rule, so a "confirm your email" reminder still reaches them.
   */
  sendToUnverified?: boolean;
  /** Bearer token of the cron route GET or POST /nudge/run (16+ characters). Without it the route is disabled. */
  cronSecret?: string;
  /** Events the browser may send to POST /nudge/track (default none). The reserved ones cannot be listed. */
  clientEvents?: string[];
  from: string;
  // biome-ignore lint/suspicious/noConfusingVoidType: a send callback may return nothing
  send: (email: OutgoingEmail, ctx: SendContext) => Promise<{ id?: string } | void>;
  /** Turns the `react` of a template into html, for example React Email's `render`. Required for react templates. */
  render?: (node: unknown) => string | Promise<string>;
  sequences: SequenceDef[];
  grace?: Duration;
  dailyBudget?: number;
  maxPerRun?: number;
  /** Past this many milliseconds a run starts no new candidate and reports `stoppedBy: "deadline"` (default 240000). */
  maxRunMs?: number;
  /**
   * How long send rows, and the data of activity rows (`lastData`), are kept: at the end of each run, older send rows
   * are deleted and the `lastData` of activity not seen since is cleared. Must be at least the longest step delay
   * plus grace plus one day, or a key that still guards against a resend would go. Default: 365 days, or that minimum
   * when it is longer. `false` keeps everything until the account is deleted.
   */
  retention?: Duration | false;
  sendTimeoutMs?: number;
  /** Time limit of the project's callbacks: templates, stop functions, stillEligible, candidates() (default 30000). */
  callbackTimeoutMs?: number;
  locale?: (user: NudgeUser) => string | undefined;
  /** A global condition, such as consent: false skips "not_eligible", a throw or a timeout skips "error". */
  canReceive?: (user: NudgeUser, ctx: { sequence: string; category: Category }) => boolean | Promise<boolean>;
  /**
   * The hours emails may leave, in the user's time zone: `from` included, `to` excluded, 0 to 23, and it may wrap
   * midnight (from 22 to 6). Outside it the email is skipped "outside_hours" and the next run tries again; it needs
   * a grace of at least 24h. An unknown time zone falls back to `defaultTimeZone` (default "UTC").
   */
  sendWindow?: {
    from: number;
    to: number;
    timeZone?: (user: NudgeUser) => string | undefined;
    defaultTimeZone?: string;
  };
  appUrl?: string;
  isAdmin?: (user: NudgeUser) => boolean;
  /**
   * Where the admin preview finds the images a template attaches inline (`<img src="cid:logo">`): a URL by content id,
   * `{ logo: "https://example.com/logo.png" }`, or a function returning one (undefined leaves the reference as is).
   * Applied to the preview's html only, never to a sent email, test sends included.
   */
  previewAssets?: Record<string, string> | ((id: string) => string | undefined);
  /** `locale` is the language of the built-in unsubscribe page (default "en"). */
  unsubscribe?: { redirectTo?: string; locale?: "en" | "fr" };
  testRecipient?: string;
  /** Renames the plugin's tables or columns, like any Better Auth plugin: `{ nudgeSend: { modelName: "nudge_sends" } }`. */
  schema?: InferOptionSchema<typeof nudgeSchema>;
}

export interface SequenceReport {
  sent: number;
  dryRun: number;
  failed: number;
  skipped: Partial<Record<SkipReason, number>>;
  error?: string;
}
export interface RunReport {
  startedAt: string;
  durationMs: number;
  /** True when another run holds the lock: this one did nothing. */
  locked?: true;
  /** True when the run stopped early, see stoppedBy. */
  tripped: boolean;
  /** `lockLost`: another run took the lock over after this one stopped refreshing it (slow callbacks). */
  stoppedBy?: "deadline" | "maxPerRun" | "lockLost";
  perSequence: Record<string, SequenceReport>;
  /** Claimed rows left by a run that died mid-send: never resent, shown in the admin. Undefined when the run was
   * locked or the count failed. */
  stuck?: number;
  /** Send rows deleted by retention (0 without it). Undefined when the run was locked or the purge failed. */
  purged?: number;
}
export interface PlanRow {
  sequence: string;
  mode: "live" | "dry_run";
  step: string;
  userId: string;
  email: string | null;
  /** Set for an organization sequence; the name is null once the organization is gone. */
  organizationId: string | null;
  organizationName: string | null;
  anchor: string;
  dueAt: string;
  skip: SkipReason | null;
}
/** The next run, read only: the first 500 emails due, and per sequence the count of each outcome. */
export interface Plan {
  rows: PlanRow[];
  counts: Record<string, Partial<Record<SkipReason | "due", number>>>;
  /** The same counts per step: sequence id, then step id (a step with no candidate due is absent). */
  stepCounts: Record<string, Record<string, Partial<Record<SkipReason | "due", number>>>>;
  truncated: boolean;
  /** Sequences whose evaluation threw (candidates(), the database), with the error. */
  errors: Record<string, string>;
}

/** What GET /nudge/preferences answers: the marketing sequences that are not off, and what the person turned off. */
export interface Preferences {
  /** False once the person unsubscribed from all marketing. */
  all: boolean;
  /** True after a bounce or a complaint: nothing is sent and the person cannot change anything. */
  suppressed: boolean;
  /** True with a session; false through an email link, which may only unsubscribe (show "sign in to resubscribe"). */
  canResubscribe: boolean;
  /** `subscribed` is the sequence's own row only: with `all` false nothing marketing is sent whatever it says. */
  sequences: Array<{ id: string; label: string; description?: string; subscribed: boolean }>;
}
/** Everything kept about one user (admin view: the last 100 sends; nudgeExportUser: every send). */
export interface UserRecord {
  user: { id: string; email: string; name: string | null; emailVerified: boolean; createdAt: Date };
  activity: Activity[];
  sends: SendRow[];
  unsubscribes: Array<{ scope: string; reason: string | null; createdAt: Date }>;
}
