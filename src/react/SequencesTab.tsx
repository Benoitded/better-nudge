import { useEffect, useId, useRef, useState } from "react";
import type { Mode } from "../types";
import type { Labels } from "./labels";
import {
  type DayInfo,
  delayLabel,
  errorMessage,
  Fill,
  fill,
  Loaded,
  type NudgeAdminClient,
  type SequenceInfo,
  type StepInfo,
  type TabProps,
  unwrap,
  useAdminData,
  useCx,
  useQuery,
} from "./shared";

const MODES: Mode[] = ["off", "dry_run", "live"];
const BAR_MAX = 26;

// The subjects of the steps, rendered once per client, step and inputs for the session (a failure is not kept).
const subjects = new WeakMap<NudgeAdminClient, Map<string, Promise<string>>>();
/**
 * A step's subject rendered with its sample values, from the session cache or the server.
 * @param client - The admin client.
 * @param ref - The sequence and step ids.
 * @returns The subject.
 */
function subjectOf(client: NudgeAdminClient, ref: { sequence: string; step: string }): Promise<string> {
  const cache = subjects.get(client) ?? new Map<string, Promise<string>>();
  subjects.set(client, cache);
  const key = JSON.stringify(ref);
  const hit = cache.get(key);
  if (hit) return hit;
  const subject = unwrap(client.nudge.admin.preview(ref)).then((e) => e.subject);
  cache.set(key, subject);
  subject.catch(() => cache.delete(key));
  return subject;
}

const modeWords = (l: Labels) => ({
  label: { off: l.modeOff, dry_run: l.modeDryRun, live: l.modeLive } as Record<Mode, string>,
  help: { off: l.modeOffHelp, dry_run: l.modeDryRunHelp, live: l.modeLiveHelp } as Record<Mode, string>,
});

/**
 * Where a sequence starts and what stops it, and who it writes to, in words.
 * @param s - The sequence.
 * @param l - The labels.
 * @param sendToUnverified - The `sendToUnverified` option.
 * @returns `starts`, `stops` and `audience`.
 */
export function sequenceRules(s: SequenceInfo, l: Labels, sendToUnverified: boolean) {
  const start = s.start;
  const starts = !start
    ? l.startCandidates
    : start.event === "signup"
      ? l.startSignup
      : fill(start.kind === "first" ? l.startFirst : l.startLast, { event: start.event });
  const stopParts = (s.stopWhen ?? []).map((w) =>
    w.kind === "custom" ? l.stopCustom : fill(l.stopEvent, { event: w.event }),
  );
  if (s.stillEligible) stopParts.push(l.stopIneligible);
  const stops = stopParts.length ? stopParts.join(` ${l.or} `) : l.stopNever;
  const categories = new Set(s.steps.map((st) => st.category));
  const audience =
    s.scope === "organization"
      ? s.recipients === "custom"
        ? l.audienceCustom
        : fill(l.audienceRoles, { roles: (s.recipients ?? ["owner"]).join(", ") })
      : categories.size > 1
        ? l.audienceMixed
        : categories.has("transactional")
          ? l.audienceTransactional
          : sendToUnverified
            ? l.audienceMarketing
            : l.audienceMarketingVerified;
  return { starts, stops, audience };
}

/** True for a day the server counted ("counted" is absent from an older server, which only sent counted days). */
const isCounted = (day: DayInfo) => day.counted !== false;

/**
 * A day's counts in words: "12 sent, 1 failed", "Nothing", or "Not counted" for a day the server could not count.
 * @param day - The day's counts.
 * @param l - The labels.
 * @param locale - The BCP 47 tag (optional).
 * @returns The text.
 */
const dayText = (day: DayInfo, l: Labels, locale?: string) => {
  if (!isCounted(day)) return l.notCounted;
  const parts = [
    day.sent ? fill(l.countSent, { n: day.sent }, locale) : "",
    day.dryRun ? fill(l.countDryRun, { n: day.dryRun }, locale) : "",
    day.failed ? fill(l.countFailed, { n: day.failed }, locale) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : l.nothing;
};

/**
 * One bar per UTC day the server sent (30, the last one the server's today); hovering one shows its date and counts.
 * @param daily - The days, oldest first.
 * @param live - Whether the sequence is live (muted bars otherwise).
 * @param l - The labels.
 * @param locale - The BCP 47 tag (optional).
 * @returns The chart.
 */
function Spark({ daily, live, l, locale }: { daily: DayInfo[]; live: boolean; l: Labels; locale: string | undefined }) {
  const cx = useCx();
  const [hover, setHover] = useState<number | null>(null);
  const days = daily;
  const total = (d: DayInfo) => d.sent + d.dryRun + d.failed;
  const max = Math.max(1, ...days.map(total));
  const dateText = (i: number) =>
    i === days.length - 1
      ? l.today
      : i === days.length - 2
        ? l.yesterday
        : new Date(`${days[i].date}T12:00:00Z`).toLocaleDateString(locale, {
            weekday: "short",
            month: "short",
            day: "numeric",
            timeZone: "UTC",
          });
  const sum = (k: "sent" | "dryRun" | "failed") => daily.reduce((n, d) => n + d[k], 0);
  const missing = days.filter((d) => !isCounted(d)).length;
  const summary = [
    fill(l.countSent, { n: sum("sent") }, locale),
    fill(l.countDryRun, { n: sum("dryRun") }, locale),
    fill(l.countFailed, { n: sum("failed") }, locale),
    ...(missing ? [fill(l.daysNotCounted, { n: missing }, locale)] : []),
  ].join(", ");
  return (
    <div
      className={cx(`nudge-spark${live ? "" : " nudge-spark--muted"}`)}
      role="img"
      aria-label={`${l.last30Days}${l.labelValueSeparator}${summary}`}
      onMouseLeave={() => setHover(null)}
    >
      {days.map((day, i) => (
        // biome-ignore lint/a11y/noStaticElementInteractions: a hover detail; the chart's label and the columns carry the numbers.
        <span
          key={day.date}
          className={cx("nudge-spark-slot")}
          data-today={i === days.length - 1 || undefined}
          data-hover={hover === i || undefined}
          onMouseEnter={() => setHover(i)}
        >
          <span
            className={cx(isCounted(day) ? "nudge-spark-bar" : "nudge-spark-gap")}
            style={isCounted(day) ? { height: Math.max(2, Math.round((total(day) / max) * BAR_MAX)) } : undefined}
          />
        </span>
      ))}
      {hover !== null && (
        <span
          className={cx("nudge-tip")}
          style={{ left: `clamp(0px, ${hover * 6 - 40}px, calc(100% - 110px))` }}
          aria-hidden="true"
        >
          <span className={cx("nudge-tip-date")}>{dateText(hover)}</span>
          <span>{dayText(days[hover], l, locale)}</span>
        </span>
      )}
    </div>
  );
}

/**
 * The mode of a sequence as a dot and a word, opening a menu of the three modes with a line of help each. Every item
 * is a button: arrow keys never change the mode, Escape closes the menu.
 * @param seq - The sequence.
 * @param nameId - The id of the element naming the sequence.
 * @param l - The labels.
 * @param onPick - Called with the mode picked, when it differs.
 * @returns The control.
 */
function ModeMenu({
  seq,
  nameId,
  l,
  onPick,
}: {
  seq: SequenceInfo;
  nameId: string;
  l: Labels;
  onPick: (mode: Mode) => void;
}) {
  const cx = useCx();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const words = modeWords(l);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    // On the document, like the click away: Escape closes the menu wherever the focus is.
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(false);
      if (root.current?.contains(document.activeElement) || document.activeElement === document.body)
        trigger.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", onEscape);
    };
  }, [open]);
  return (
    <div className={cx("nudge-mode")} ref={root}>
      <button
        ref={trigger}
        type="button"
        className={cx(`nudge-mode-btn nudge-mode--${seq.mode}`)}
        aria-expanded={open}
        aria-describedby={nameId}
        title={seq.source === "admin" ? l.setByAdmin : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={cx("nudge-dot")} aria-hidden="true" />
        {words.label[seq.mode]}
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" aria-hidden="true">
          <path d="M4 6l4 4 4-4" />
        </svg>
      </button>
      {open && (
        <fieldset className={cx("nudge-menu")} aria-label={`${l.mode}${l.labelValueSeparator}${seq.label ?? seq.id}`}>
          {MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={cx(`nudge-menu-item nudge-mode--${m}`)}
              aria-pressed={seq.mode === m}
              onClick={() => {
                setOpen(false);
                trigger.current?.focus();
                if (m !== seq.mode) onPick(m);
              }}
            >
              <span className={cx("nudge-menu-label")}>
                <span className={cx("nudge-dot")} aria-hidden="true" />
                {words.label[m]}
              </span>
              <span className={cx("nudge-menu-help")}>{words.help[m]}</span>
            </button>
          ))}
        </fieldset>
      )}
    </div>
  );
}

/**
 * One step of an open sequence: its day, its subject rendered with the sample values (once per session), its last 30
 * days, how many the next run would send (live) or record (dry run), and "Preview" and "Send test".
 * @returns The row.
 */
function StepRow({
  client,
  seq,
  step,
  dueNow,
  l,
  locale,
  openEmail,
}: {
  client: NudgeAdminClient;
  seq: SequenceInfo;
  step: StepInfo;
  dueNow: number | null;
  l: Labels;
  locale: string | undefined;
  openEmail: TabProps["openEmail"];
}) {
  const cx = useCx();
  const subject = useQuery(() => subjectOf(client, { sequence: seq.id, step: step.id }), [client, seq.id, step.id]);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const c = step.counts;
  const due =
    !dueNow || seq.mode === "off"
      ? ""
      : fill(seq.mode === "live" ? l.countDueNow : l.countWouldRecord, { n: dueNow }, locale);
  const sendTest = async () => {
    setTest(null);
    try {
      await unwrap(client.nudge.admin.testSend({ sequence: seq.id, step: step.id }));
      setTest({ ok: true, message: l.testSent });
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    }
  };
  return (
    <li className={cx("nudge-step-row")}>
      <span className={cx("nudge-step-day")}>{delayLabel(step.after, l.day)}</span>
      <span className={cx("nudge-step-subject")} title={step.id}>
        {subject.data ?? (subject.error ? <code className={cx("nudge-id")}>{step.id}</code> : "…")}
      </span>
      <span className={cx("nudge-num")}>
        {c &&
          (seq.mode === "dry_run" && !c.sent30d
            ? fill(l.countDryRun, { n: c.dryRun30d }, locale)
            : fill(l.countSent, { n: c.sent30d }, locale))}
      </span>
      <span className={cx("nudge-num nudge-muted")}>{due}</span>
      <span className={cx("nudge-num nudge-bad")}>
        {c?.failed30d ? fill(l.countFailed, { n: c.failed30d }, locale) : ""}
      </span>
      <span className={cx("nudge-step-actions")}>
        {test && (
          <span className={cx(test.ok ? "nudge-muted" : "nudge-bad")} role="status">
            {test.message}
          </span>
        )}
        {openEmail && (
          <button
            type="button"
            className={cx("nudge-link")}
            onClick={() => openEmail({ sequence: seq.id, step: step.id })}
          >
            {l.preview}
          </button>
        )}
        <button type="button" className={cx("nudge-link")} onClick={sendTest}>
          {l.sendTestShort}
        </button>
      </span>
    </li>
  );
}

/**
 * The ledger of sequences: a summary sentence, then one row per sequence with its last 30 days (a bar per day), its
 * sends, how many are stopped now, its failures and its mode (going live asks first). A row opens on its steps.
 * @param client - The admin client.
 * @param l - The labels.
 * @param locale - The BCP 47 tag (optional).
 * @param openEmail - Opens a step in the Emails tab (optional: without it, no "Preview").
 * @returns The sequences tab.
 */
export function SequencesTab({ client, l, locale, openEmail }: TabProps) {
  const { sequences, plan } = useAdminData();
  const cx = useCx();
  const id = useId();
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const planData = plan?.data ?? null;

  const setMode = async (sequence: string, mode: Mode) => {
    setPending(null);
    setFailure(null);
    try {
      await sequences.setMode(sequence, mode);
      plan?.reload();
    } catch (err) {
      setFailure(errorMessage(err));
    }
  };

  return (
    <Loaded query={sequences} l={l} isEmpty={(d) => d.sequences.length === 0}>
      {(d) => {
        const sum = (f: (s: SequenceInfo) => number | undefined) => d.sequences.reduce((n, s) => n + (f(s) ?? 0), 0);
        const dry = sum((s) => s.counts.dryRun30d);
        const stopped = planData ? sum((s) => (s.mode === "off" ? 0 : planData.counts[s.id]?.stopped)) : null;
        const pendingSeq = d.sequences.find((s) => s.id === pending);
        const sentence = (label: string, n: number) => (
          <>
            {" "}
            <Fill label={label} values={{ n }} locale={locale} />
          </>
        );
        return (
          <>
            <p className={cx("nudge-summary")}>
              <Fill label={l.summarySent} values={{ n: sum((s) => s.counts.sent30d) }} locale={locale} />
              {dry > 0 && sentence(l.summaryDryRun, dry)}
              {stopped ? sentence(l.summaryStopped, stopped) : null}
              {d.unsubscribes30d !== undefined && sentence(l.summaryUnsubscribed, d.unsubscribes30d)}
            </p>
            {pendingSeq && (
              <div className={cx("nudge-confirm")}>
                <span>{fill(l.confirmLive, { name: pendingSeq.label ?? pendingSeq.id })}</span>
                <button type="button" className={cx("nudge-btn nudge-btn--quiet")} onClick={() => setPending(null)}>
                  {l.cancel}
                </button>
                <button
                  type="button"
                  className={cx("nudge-btn nudge-btn--primary")}
                  onClick={() => setMode(pendingSeq.id, "live")}
                >
                  {l.goLive}
                </button>
              </div>
            )}
            {failure && (
              <p className={cx("nudge-note nudge-note--error")} role="alert">
                {failure}
              </p>
            )}
            <div className={cx("nudge-ledger")}>
              <div className={cx("nudge-ledger-row nudge-ledger-head")} aria-hidden="true">
                <span className={cx("nudge-ledger-head-name")}>{l.sequence}</span>
                <span>{l.last30Days}</span>
                <span className={cx("nudge-num")}>{l.sent}</span>
                <span className={cx("nudge-num")} title={l.stoppedNowHelp}>
                  {l.stoppedNow}
                </span>
                <span className={cx("nudge-num")}>{l.failed}</span>
                <span className={cx("nudge-num")}>{l.mode}</span>
              </div>
              <ul className={cx("nudge-list")}>
                {d.sequences.map((s) => {
                  const isOpen = Boolean(open[s.id]);
                  const nameId = `${id}-${s.id}-name`;
                  const stepsId = `${id}-${s.id}-steps`;
                  const failed = s.counts.failed30d ?? 0;
                  const stoppedNow = planData && s.mode !== "off" ? (planData.counts[s.id]?.stopped ?? 0) : null;
                  const rules = sequenceRules(s, l, Boolean(d.sendToUnverified));
                  return (
                    <li key={s.id} className={cx("nudge-ledger-item")}>
                      <div className={cx("nudge-ledger-row")}>
                        <button
                          type="button"
                          className={cx("nudge-ledger-title")}
                          aria-expanded={isOpen}
                          aria-controls={stepsId}
                          onClick={() => setOpen({ ...open, [s.id]: !isOpen })}
                        >
                          <svg
                            className={cx("nudge-chevron")}
                            viewBox="0 0 16 16"
                            width="14"
                            height="14"
                            fill="none"
                            stroke="currentColor"
                            aria-hidden="true"
                          >
                            <path d="M6 4l4 4-4 4" />
                          </svg>
                          <span className={cx("nudge-ledger-name")}>
                            <span id={nameId}>{s.label ?? s.id}</span>
                            <span className={cx("nudge-muted")}>{s.description ?? s.id}</span>
                          </span>
                        </button>
                        {s.daily ? <Spark daily={s.daily} live={s.mode === "live"} l={l} locale={locale} /> : <span />}
                        <span className={cx("nudge-num nudge-ledger-sent")}>
                          <span className={cx("nudge-sr")}>
                            {l.sent}
                            {l.labelValueSeparator}
                          </span>
                          {s.mode === "dry_run" && !s.counts.sent30d
                            ? fill(l.countDryRun, { n: s.counts.dryRun30d ?? 0 }, locale)
                            : s.counts.sent30d}
                        </span>
                        <span className={cx("nudge-num nudge-muted")} title={l.stoppedNowHelp}>
                          <span className={cx("nudge-sr")}>
                            {l.stoppedNow}
                            {l.labelValueSeparator}
                          </span>
                          {stoppedNow ?? "–"}
                        </span>
                        <span className={cx(`nudge-num ${failed ? "nudge-bad" : "nudge-faint"}`)}>
                          <span className={cx("nudge-sr")}>
                            {l.failed}
                            {l.labelValueSeparator}
                          </span>
                          {failed}
                        </span>
                        <ModeMenu
                          seq={s}
                          nameId={nameId}
                          l={l}
                          onPick={(m) => (m === "live" ? setPending(s.id) : void setMode(s.id, m))}
                        />
                      </div>
                      {isOpen && (
                        <div className={cx("nudge-steps-panel")} id={stepsId}>
                          <ol className={cx("nudge-list")}>
                            {s.steps.map((st) => (
                              <StepRow
                                key={st.id}
                                client={client}
                                seq={s}
                                step={st}
                                dueNow={planData ? (planData.stepCounts?.[s.id]?.[st.id]?.due ?? 0) : null}
                                l={l}
                                locale={locale}
                                openEmail={openEmail}
                              />
                            ))}
                          </ol>
                          <p className={cx("nudge-steps-foot")}>
                            <span>
                              {l.starts} <strong>{rules.starts}</strong>
                            </span>
                            <span>
                              {l.stops} <strong>{rules.stops}</strong>
                            </span>
                            <span>{rules.audience}</span>
                          </p>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          </>
        );
      }}
    </Loaded>
  );
}
