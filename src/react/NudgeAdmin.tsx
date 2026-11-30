import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import { EmailsTab } from "./EmailsTab";
import { useNudgeSequences, usePlanQuery } from "./hooks";
import type { Labels } from "./labels";
import { PeopleTab } from "./PeopleTab";
import { PlanTab } from "./PlanTab";
import { PreviewFrame } from "./PreviewFrame";
import { SendsTab } from "./SendsTab";
import { SequencesTab } from "./SequencesTab";
import {
  type AdminData,
  AdminDataProvider,
  fill,
  labelsFor,
  type NudgeAdminClient,
  schemeAttr,
  type TabProps,
  UnstyledProvider,
} from "./shared";

const TABS = ["sequences", "emails", "plan", "sends", "people"] as const;
export type NudgeTab = (typeof TABS)[number];
const PARAM = "nudgeTab";
const EMAIL_PARAM = "email";

export interface NudgeAdminProps {
  client: NudgeAdminClient;
  labels?: Partial<Labels>;
  defaultTab?: NudgeTab;
  now?: Date;
  /** The BCP 47 tag of dates and relative times; "fr" also defaults the labels to French (optional). */
  locale?: string;
  /** Renders without the `nudge-` classes, so the stylesheet has no effect: bring your own CSS (optional). */
  unstyled?: boolean;
  /** "light" or "dark" pins the palette; "system" (default) follows a `data-theme` or `.dark` / `.light` ancestor, else the OS (optional). */
  colorScheme?: "light" | "dark" | "system";
}

const isTab = (v: unknown): v is NudgeTab => TABS.includes(v as NudgeTab);

/**
 * Loads the sequences once, and the plan once `plan` is set (then kept, shared by every tab), for the tabs below.
 * @param client - The admin client.
 * @param plan - Load the plan: true once a tab that shows it was shown.
 * @param children - Renders with the data.
 * @returns The provider.
 */
function AdminDataLoader({
  client,
  plan,
  children,
}: {
  client: NudgeAdminClient;
  plan: boolean;
  children: (data: AdminData) => ReactNode;
}) {
  const sequences = useNudgeSequences(client);
  const planQuery = usePlanQuery(client, plan);
  const data = { sequences, plan: plan ? planQuery : null };
  return <AdminDataProvider value={data}>{children(data)}</AdminDataProvider>;
}

/** The tabs that show the plan: it evaluates every sequence, so it loads only once one of them is shown. */
const PLAN_TABS: NudgeTab[] = ["sequences", "plan"];

/**
 * The nudge admin: sequences and their mode, every email in a playground, the next run's plan, the send history and
 * a lookup of one person, in five tabs kept in `?nudgeTab=` (and the email shown in `?email=<sequence>.<step>`).
 * Import `better-nudge/react/styles.css` once for its look.
 * @param client - A Better Auth client with `nudgeClient()` (or anything with the same `nudge.admin.*` calls).
 * @param labels - Replaces some of the English strings (optional).
 * @param defaultTab - The tab shown when the URL names none (default: "sequences", optional).
 * @param now - The reference date for relative times (default: the current date, optional).
 * @param locale - The BCP 47 tag of dates and relative times (optional).
 * @param unstyled - Drops the `nudge-` classes (default: false, optional).
 * @param colorScheme - "light", "dark" or "system" (default: "system", optional).
 * @returns The admin.
 */
export function NudgeAdmin({
  client,
  labels,
  defaultTab = "sequences",
  now,
  locale,
  unstyled = false,
  colorScheme,
}: NudgeAdminProps) {
  const l = labelsFor(locale, labels);
  const cx = (c: string) => (unstyled ? undefined : c);
  const [tab, setTab] = useState<NudgeTab>(defaultTab);
  const [email, setEmail] = useState<string>();
  // Null until the URL is read, so a link to another tab never starts the plan; then true once a plan tab showed.
  const [planShown, setPlanShown] = useState<boolean | null>(null);
  const id = useId();

  // The URL is read after mount, never during render, so server rendering and hydration agree.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get(PARAM);
    if (isTab(fromUrl)) setTab(fromUrl);
    setEmail(params.get(EMAIL_PARAM) ?? undefined);
    setPlanShown(false);
  }, []);
  const plan = planShown !== null && (planShown || PLAN_TABS.includes(tab));
  useEffect(() => {
    if (plan) setPlanShown(true);
  }, [plan]);

  const writeUrl = (next: NudgeTab, nextEmail?: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set(PARAM, next);
    if (next === "emails" && nextEmail) url.searchParams.set(EMAIL_PARAM, nextEmail);
    else url.searchParams.delete(EMAIL_PARAM);
    window.history.replaceState(window.history.state, "", url);
  };
  const select = (next: NudgeTab) => {
    setTab(next);
    writeUrl(next, email);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!move) return;
    const next = TABS[(TABS.indexOf(tab) + move + TABS.length) % TABS.length];
    select(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };

  const props: TabProps = {
    client,
    l,
    now: now ?? new Date(),
    locale,
    email,
    openEmail: ({ sequence, step }) => {
      const key = `${sequence}.${step}`;
      setEmail(key);
      setTab("emails");
      writeUrl("emails", key);
    },
    onEmailChange: (key) => {
      setEmail(key);
      writeUrl("emails", key);
    },
  };
  return (
    <UnstyledProvider value={unstyled}>
      <AdminDataLoader client={client} plan={plan}>
        {({ plan, sequences }) => {
          // What the next run would really send: the live sequences only (a dry run records, it sends nothing).
          const live = new Set(sequences.data?.sequences.filter((s) => s.mode === "live").map((s) => s.id));
          const due =
            plan?.data && sequences.data
              ? Object.entries(plan.data.counts).reduce((n, [s, c]) => n + (live.has(s) ? (c.due ?? 0) : 0), 0)
              : null;
          return (
            <div className={cx("nudge-admin")} data-nudge-scheme={schemeAttr(colorScheme)}>
              <div className={cx("nudge-head")}>
                <div className={cx("nudge-tabs")} role="tablist" aria-label={l.tabs} onKeyDown={onKeyDown}>
                  {TABS.map((t) => (
                    <button
                      key={t}
                      type="button"
                      role="tab"
                      id={`${id}-tab-${t}`}
                      aria-selected={t === tab}
                      aria-controls={`${id}-panel`}
                      tabIndex={t === tab ? 0 : -1}
                      className={cx("nudge-tab")}
                      onClick={() => select(t)}
                    >
                      {l[t]}
                    </button>
                  ))}
                </div>
                {due !== null && (
                  <span className={cx("nudge-head-due")}>{fill(l.dueAtNextRun, { n: due }, locale)}</span>
                )}
              </div>
              <div
                className={cx("nudge-panel")}
                role="tabpanel"
                id={`${id}-panel`}
                aria-labelledby={`${id}-tab-${tab}`}
              >
                {tab === "sequences" && <SequencesTab {...props} />}
                {tab === "emails" && <EmailsTab {...props} />}
                {tab === "plan" && <PlanTab {...props} />}
                {tab === "sends" && <SendsTab {...props} />}
                {tab === "people" && <PeopleTab {...props} />}
              </div>
            </div>
          );
        }}
      </AdminDataLoader>
    </UnstyledProvider>
  );
}

/** The props of a standalone admin view (`NudgeSequences`, `NudgeEmails`, `NudgePlan`, `NudgeSends`, `NudgePerson`). */
export interface NudgeViewProps {
  client: NudgeAdminClient;
  labels?: Partial<Labels>;
  now?: Date;
  /** The BCP 47 tag of dates and relative times; "fr" also defaults the labels to French (optional). */
  locale?: string;
  /** Renders without the `nudge-` classes, so the stylesheet has no effect: bring your own CSS (optional). */
  unstyled?: boolean;
  /** "light" or "dark" pins the palette; "system" (default) follows a `data-theme` or `.dark` / `.light` ancestor, else the OS (optional). */
  colorScheme?: "light" | "dark" | "system";
  /** `NudgeSequences`: shows "Preview" on each step and calls this with it, to open your own view (optional). */
  onPreview?: (ref: { sequence: string; step: string }) => void;
  /** `NudgeEmails`: the email shown first, "<sequence>.<step>" (optional). */
  email?: string;
}

/**
 * Turns a tab into a component of its own, framed like the admin.
 * @param Tab - The tab.
 * @param plan - Whether the tab reads the plan.
 * @returns The standalone view.
 */
const standalone =
  (Tab: (props: TabProps) => ReactNode, plan: boolean) =>
  ({ client, labels, now, locale, unstyled = false, colorScheme, onPreview, email }: NudgeViewProps) => (
    <UnstyledProvider value={unstyled}>
      <AdminDataLoader client={client} plan={plan}>
        {() => (
          <div className={unstyled ? undefined : "nudge-admin"} data-nudge-scheme={schemeAttr(colorScheme)}>
            <div className={unstyled ? undefined : "nudge-panel"}>
              <Tab
                client={client}
                l={labelsFor(locale, labels)}
                now={now ?? new Date()}
                locale={locale}
                openEmail={onPreview}
                email={email}
              />
            </div>
          </div>
        )}
      </AdminDataLoader>
    </UnstyledProvider>
  );

/** The admin's Sequences tab on its own: each sequence, its mode, its last 30 days and its steps. */
export const NudgeSequences = standalone(SequencesTab, true);
/** The admin's Emails tab on its own: every email in a playground, with sample values or a real person's. */
export const NudgeEmails = standalone(EmailsTab, false);
/** The admin's Next run tab on its own: what the next run would send, and why the others are skipped. */
export const NudgePlan = standalone(PlanTab, true);
/** The admin's Sent tab on its own: the send history, by day, with the detail of each send. */
export const NudgeSends = standalone(SendsTab, false);
/** The admin's People tab on its own: one person's emails and subscriptions, with actions. */
export const NudgePerson = standalone(PeopleTab, false);

/** The props of `NudgeEmailPreview`. */
export interface NudgeEmailPreviewProps {
  client: NudgeAdminClient;
  /** The sequence id. */
  sequence: string;
  /** The step id. */
  step: string;
  labels?: Partial<Labels>;
  /** "fr" (or fr-*) defaults the labels to French (optional). */
  locale?: string;
  /** Renders without the `nudge-` classes (optional). */
  unstyled?: boolean;
  /** "light" or "dark" pins the palette; "system" (default) follows a `data-theme` or `.dark` / `.light` ancestor, else the OS (optional). */
  colorScheme?: "light" | "dark" | "system";
}

/**
 * One email rendered for the signed-in admin in a script-free iframe, its plain text, and "Send me a test".
 * @param client - A Better Auth client with `nudgeClient()`.
 * @param sequence - The sequence id.
 * @param step - The step id.
 * @param labels - Replaces some of the strings (optional).
 * @param locale - Picks the French labels when it starts with "fr" (optional).
 * @param unstyled - Drops the `nudge-` classes (default: false, optional).
 * @param colorScheme - "light", "dark" or "system" (default: "system", optional).
 * @returns The preview.
 */
export function NudgeEmailPreview({
  client,
  sequence,
  step,
  labels,
  locale,
  unstyled = false,
  colorScheme,
}: NudgeEmailPreviewProps) {
  return (
    <UnstyledProvider value={unstyled}>
      <div className={unstyled ? undefined : "nudge-admin"} data-nudge-scheme={schemeAttr(colorScheme)}>
        <PreviewFrame client={client} l={labelsFor(locale, labels)} sequence={sequence} step={step} />
      </div>
    </UnstyledProvider>
  );
}
