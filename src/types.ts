export type Duration = `${number}${"h" | "d" | "w"}`;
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
}
export interface TemplateContext {
  user: NudgeUser;
  data: Record<string, unknown>;
  sequence: string;
  step: number;
  anchor: Date;
  locale?: string;
  unsubscribeUrl?: string;
  appUrl: string;
}
export type Template = (ctx: TemplateContext) => EmailContent | Promise<EmailContent>;

export interface Trigger {
  kind: "first" | "last";
  event: string;
}
export interface Candidate {
  userId: string;
  anchor: Date;
  data?: Record<string, unknown>;
}
export type StopFn = (c: Candidate & { user: NudgeUser }) => boolean | Promise<boolean>;

export interface StepDef {
  after: Duration;
  afterMs: number;
  template: Template;
  category: Category;
  preview?: Record<string, unknown>;
}
export interface SequenceDef {
  id: string;
  start?: Trigger;
  candidates?: (args: { now: Date; window: { from: Date; to: Date } }) => Promise<Candidate[]>;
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
  headers: Record<string, string>;
  idempotencyKey: string;
}
export interface NudgeOptions {
  secret: string;
  from: string;
  // biome-ignore lint/suspicious/noConfusingVoidType: a send callback may return nothing
  send: (email: OutgoingEmail) => Promise<{ id?: string } | void>;
  sequences: SequenceDef[];
  grace?: Duration;
  dailyBudget?: number;
  maxPerRun?: number;
  sendTimeoutMs?: number;
  locale?: (user: NudgeUser) => string | undefined;
  appUrl?: string;
  isAdmin?: (user: NudgeUser) => boolean;
  unsubscribe?: { redirectTo?: string };
  testRecipient?: string;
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
  step: number;
  userId: string;
  email: string | null;
  anchor: string;
  dueAt: string;
  skip: SkipReason | null;
}
