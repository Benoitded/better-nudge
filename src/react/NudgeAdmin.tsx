import { type KeyboardEvent, useEffect, useId, useState } from "react";
import { frLabels } from "./fr";
import { defaultLabels, type Labels } from "./labels";
import { PeopleTab } from "./PeopleTab";
import { PlanTab } from "./PlanTab";
import { SendsTab } from "./SendsTab";
import { SequencesTab } from "./SequencesTab";
import type { NudgeAdminClient } from "./shared";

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
 * @returns The admin.
 */
export function NudgeAdmin({ client, labels, defaultTab = "sequences", now, locale }: NudgeAdminProps) {
  const l = { ...(locale?.toLowerCase().startsWith("fr") ? frLabels : defaultLabels), ...labels };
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
    <div className="nudge-admin">
      <div className="nudge-tabs" role="tablist" aria-label={l.tabs} onKeyDown={onKeyDown}>
        {TABS.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={`${id}-tab-${t}`}
            aria-selected={t === tab}
            aria-controls={`${id}-panel`}
            tabIndex={t === tab ? 0 : -1}
            className="nudge-tab"
            onClick={() => select(t)}
          >
            {l[t]}
          </button>
        ))}
      </div>
      <div className="nudge-panel" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${tab}`}>
        {tab === "sequences" && <SequencesTab {...props} />}
        {tab === "plan" && <PlanTab {...props} />}
        {tab === "sends" && <SendsTab {...props} />}
        {tab === "people" && <PeopleTab {...props} />}
      </div>
    </div>
  );
}
