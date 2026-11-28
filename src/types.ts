import type { InferOptionSchema } from "better-auth/types";
import type { nudgeSchema } from "./schema";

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
export interface EmailContent {
  subject: string;
  html?: string;
  text?: string;
  react?: unknown;
  replyTo?: string;
  tags?: Record<string, string>;
}
export interface TemplateContext<D = Record<string, unknown>> {
  user: NudgeUser;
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
  userId: string;
  anchor: Date;
  data?: Record<string, unknown>;
}
export type CandidateInput = Omit<Candidate, "anchor"> & { anchor: Date | string | number };
export type StopFn = (c: Candidate & { user: NudgeUser }) => boolean | Promise<boolean>;

export interface StepDef {
  /** Stable id, part of the send key. */
  id: string;
  after: Duration;
  /** @internal */
  afterMs: number;
  template: Template;
  category: Category;
  preview?: Record<string, unknown>;
}
export interface SequenceDef {
  id: string;
  start?: Trigger;
  /** May return the anchor as a Date, an ISO string or a timestamp; invalid rows are skipped "error". */
  candidates?: (args: { now: Date; window: { from: Date; to: Date } }) => Promise<CandidateInput[]>;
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
  /** Signs the unsubscribe links (32+ characters). */
  secret: string;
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
  sendTimeoutMs?: number;
  /** Time limit of the project's callbacks: templates, stop functions, stillEligible, candidates() (default 30000). */
  callbackTimeoutMs?: number;
  locale?: (user: NudgeUser) => string | undefined;
  appUrl?: string;
  isAdmin?: (user: NudgeUser) => boolean;
  unsubscribe?: { redirectTo?: string };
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
  tripped: boolean;
  perSequence: Record<string, SequenceReport>;
}
export interface PlanRow {
  sequence: string;
  mode: "live" | "dry_run";
  step: string;
  userId: string;
  email: string | null;
  anchor: string;
  dueAt: string;
  skip: SkipReason | null;
}
/** The next run, read only: the first 500 emails due, and per sequence the count of each outcome. */
export interface Plan {
  rows: PlanRow[];
  counts: Record<string, Partial<Record<SkipReason | "due", number>>>;
  truncated: boolean;
  /** Sequences whose evaluation threw (candidates(), the database), with the error. */
  errors: Record<string, string>;
}
