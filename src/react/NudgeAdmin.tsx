import { type KeyboardEvent, type ReactNode, useEffect, useId, useState } from "react";
import type { Labels } from "./labels";
import { PeopleTab } from "./PeopleTab";
import { PlanTab } from "./PlanTab";
import { PreviewFrame } from "./PreviewFrame";
import { SendsTab } from "./SendsTab";
import { SequencesTab } from "./SequencesTab";
import { labelsFor, type NudgeAdminClient, schemeAttr, type TabProps, UnstyledProvider } from "./shared";

const TABS = ["sequences", "plan", "sends", "people"] as const;
export type NudgeTab = (typeof TABS)[number];
const PARAM = "nudgeTab";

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
 * The nudge admin: sequences and their mode, the next run's plan, and the send history and a lookup of one person, in four tabs
 * kept in `?nudgeTab=`. Import `better-nudge/react/styles.css` once for its look.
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
  const id = useId();

  // The URL is read after mount, never during render, so server rendering and hydration agree.
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get(PARAM);
    if (isTab(fromUrl)) setTab(fromUrl);
  }, []);

  const select = (next: NudgeTab) => {
    setTab(next);
    const url = new URL(window.location.href);
    url.searchParams.set(PARAM, next);
    window.history.replaceState(window.history.state, "", url);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const move = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!move) return;
    const next = TABS[(TABS.indexOf(tab) + move + TABS.length) % TABS.length];
    select(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };

  const props = { client, l, now: now ?? new Date(), locale };
  return (
    <UnstyledProvider value={unstyled}>
      <div className={cx("nudge-admin")} data-nudge-scheme={schemeAttr(colorScheme)}>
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
        <div className={cx("nudge-panel")} role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tab}`}>
          {tab === "sequences" && <SequencesTab {...props} />}
          {tab === "plan" && <PlanTab {...props} />}
          {tab === "sends" && <SendsTab {...props} />}
          {tab === "people" && <PeopleTab {...props} />}
        </div>
      </div>
    </UnstyledProvider>
  );
}

/** The props of a standalone admin view (`NudgeSequences`, `NudgePlan`, `NudgeSends`, `NudgePerson`). */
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
}

/**
 * Turns a tab into a component of its own, framed like the admin.
 * @param Tab - The tab.
 * @returns The standalone view.
 */
const standalone =
  (Tab: (props: TabProps) => ReactNode) =>
  ({ client, labels, now, locale, unstyled = false, colorScheme }: NudgeViewProps) => (
    <UnstyledProvider value={unstyled}>
      <div className={unstyled ? undefined : "nudge-admin"} data-nudge-scheme={schemeAttr(colorScheme)}>
        <div className={unstyled ? undefined : "nudge-panel"}>
          <Tab client={client} l={labelsFor(locale, labels)} now={now ?? new Date()} locale={locale} />
        </div>
      </div>
    </UnstyledProvider>
  );

/** The admin's Sequences tab on its own: each sequence, its mode, steps, counts and email previews. */
export const NudgeSequences = standalone(SequencesTab);
/** The admin's Next run tab on its own: what the next run would send, and why the others are skipped. */
export const NudgePlan = standalone(PlanTab);
/** The admin's Sent tab on its own: the send history, filterable. */
export const NudgeSends = standalone(SendsTab);
/** The admin's People tab on its own: one person's sends and unsubscribes, with actions. */
export const NudgePerson = standalone(PeopleTab);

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
