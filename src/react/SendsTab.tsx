import { useEffect, useRef, useState } from "react";
import { parseDuration } from "../duration";
import type { Duration, SendStatus } from "../types";
import { useNudgeSends } from "./hooks";
import type { Labels } from "./labels";
import {
  delayLabel,
  durationText,
  errorMessage,
  fill,
  OrganizationLine,
  type SendInfo,
  type TabProps,
  useAdminData,
  useCx,
} from "./shared";

const PAGE = 50;
const MAX_ATTEMPTS = 3;
const DEBOUNCE_MS = 300;
const FILTERS = ["sent", "dry_run", "failed", "stuck"] as const;
type Shown = SendStatus | "stuck";

/**
 * A claimed row the server reports `stuck` was cut short mid-send: it may or may not have gone out.
 * @param row - The send.
 * @returns The status to show.
 */
export const shownStatus = (row: SendInfo): Shown => (row.status === "claimed" && row.stuck ? "stuck" : row.status);

/**
 * The label of each shown status.
 * @param l - The labels.
 * @returns The labels by status.
 */
export const statusLabels = (l: Labels): Record<Shown, string> => ({
  sent: l.statusSent,
  dry_run: l.statusDryRun,
  failed: l.statusFailed,
  claimed: l.statusClaimed,
  stuck: l.statusStuck,
});

/**
 * A status as a dot and a word: green dot for sent, a ring for what did not go out, red for failed, amber for stuck.
 * @param status - The shown status.
 * @param l - The labels.
 * @returns The status.
 */
export function Status({ status, l }: { status: Shown; l: Labels }) {
  const cx = useCx();
  return (
    <span className={cx(`nudge-status nudge-status--${status}`)}>
      <span className={cx("nudge-dot")} aria-hidden="true" />
      {statusLabels(l)[status]}
    </span>
  );
}

/**
 * A send's subject, or a muted note when none was stored: a row is claimed before its template renders, so a send cut
 * short (stuck) or still sending has no subject yet.
 * @param row - The send.
 * @param l - The labels.
 * @returns The subject.
 */
export function Subject({ row, l }: { row: SendInfo; l: Labels }) {
  const cx = useCx();
  if (row.subject) return <>{row.subject}</>;
  return (
    <span className={cx("nudge-muted")}>
      {shownStatus(row) === "stuck" ? l.subjectNotRecordedStuck : l.subjectNotRecorded}
    </span>
  );
}

/**
 * A day heading in the admin's own time zone: "Today", "Yesterday", or the date.
 * @param date - Any time of that day.
 * @param now - The reference date.
 * @param l - The labels.
 * @param locale - The BCP 47 tag (optional).
 * @returns The heading.
 */
const dayLabel = (date: Date, now: Date, l: Labels, locale?: string) => {
  const key = (d: Date) => d.toDateString();
  if (key(date) === key(now)) return l.today;
  if (key(date) === key(new Date(now.getTime() - 86_400_000))) return l.yesterday;
  return date.toLocaleDateString(locale, { weekday: "short", month: "short", day: "numeric" });
};

/**
 * The send history, newest first, by day, 50 per page: a search by address, a sequence, a status (each with its
 * count), and the detail of one send beside the list: what happened, and for a refused address a way to suppress it.
 * @param client - The admin client.
 * @param l - The labels.
 * @param now - The reference date.
 * @param locale - The BCP 47 tag of the dates (optional).
 * @returns The sends tab.
 */
export function SendsTab({ client, l, now, locale }: TabProps) {
  const { list, name, find } = useAdminData();
  const [sequence, setSequence] = useState("");
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [to, setTo] = useState("");
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [suppressed, setSuppressed] = useState<Record<string, boolean>>({});
  // Per send: a refusal shows only on the send it was about.
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  const rowButtons = useRef(new Map<string, HTMLButtonElement>());
  const sends = useNudgeSends(client, { sequence, status, to, offset, limit: PAGE });
  const cx = useCx();
  const total = sends.data?.total ?? 0;
  const counts = sends.data?.statusCounts;

  useEffect(() => {
    const t = setTimeout(() => {
      setTo(search.trim());
      setOffset(0);
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [search]);

  const rows = sends.data?.rows ?? [];
  const groups: { label: string; rows: SendInfo[] }[] = [];
  for (const r of rows) {
    const label = dayLabel(new Date(r.createdAt), now, l, locale);
    const last = groups[groups.length - 1];
    if (last?.label === label) last.rows.push(r);
    else groups.push({ label, rows: [r] });
  }
  const row = rows.find((r) => r.id === selected) ?? null;
  const time = (d: string | Date) => new Date(d).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  const stepText = (r: SendInfo) => {
    const step = find(r.sequence, r.step).step;
    return `${name(r.sequence)} · ${step ? delayLabel(step.after, l.day) : r.step}`;
  };
  const all = counts ? counts.sent + counts.dry_run + counts.failed + counts.claimed : null;

  const suppress = async (r: SendInfo) => {
    setFailure(null);
    try {
      await sends.suppress(r.userId);
      setSuppressed((s) => ({ ...s, [r.userId]: true }));
    } catch (err) {
      setFailure({ id: r.id, message: errorMessage(err) });
    }
  };
  // Closing puts the focus back on the send's row, where it came from.
  const close = () => {
    const id = selected;
    setSelected(null);
    if (id) rowButtons.current.get(id)?.focus();
  };

  return (
    <div className={cx(`nudge-sends${row ? " nudge-sends--open" : ""}`)}>
      <div className={cx("nudge-sends-list")}>
        <div className={cx("nudge-toolbar")}>
          <label className={cx("nudge-search-field")}>
            <span className={cx("nudge-sr")}>{l.searchByEmail}</span>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5L14 14" />
            </svg>
            <input
              className={cx("nudge-input")}
              type="search"
              placeholder={l.searchByEmail}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <label>
            <span className={cx("nudge-sr")}>{l.sequence}</span>
            <select
              className={cx("nudge-select")}
              value={sequence}
              onChange={(e) => {
                setSequence(e.target.value);
                setOffset(0);
              }}
            >
              <option value="">{l.allSequences}</option>
              {list.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label ?? s.id}
                </option>
              ))}
            </select>
          </label>
          <fieldset className={cx("nudge-segmented nudge-status-filter")} aria-label={l.status}>
            {(["", ...FILTERS] as const).map((s) => {
              const n = s === "" ? all : counts?.[s];
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={status === s}
                  onClick={() => {
                    setStatus(s);
                    setOffset(0);
                  }}
                >
                  {s === "" ? l.all : statusLabels(l)[s]}
                  {n !== null && n !== undefined && (
                    <span
                      className={cx(`nudge-count${(s === "failed" || s === "stuck") && n > 0 ? " nudge-bad" : ""}`)}
                    >
                      {n}
                    </span>
                  )}
                </button>
              );
            })}
          </fieldset>
        </div>

        {sends.error ? (
          <p className={cx("nudge-note nudge-note--error")} role="alert">
            {sends.error.message}
          </p>
        ) : sends.loading && !sends.data ? (
          <p className={cx("nudge-note")}>{l.loading}</p>
        ) : rows.length === 0 ? (
          <p className={cx("nudge-empty")}>{to || status || sequence ? l.nothingMatches : l.empty}</p>
        ) : (
          <>
            {groups.map((g, gi) => {
              const sent = g.rows.filter((r) => r.status === "sent").length;
              const bad = g.rows.filter((r) => r.status === "failed" || shownStatus(r) === "stuck").length;
              // A day cut by the page edge would show short counts: those keep their heading only.
              const partial = (gi === 0 && offset > 0) || (gi === groups.length - 1 && offset + PAGE < total);
              return (
                <section key={g.label} className={cx("nudge-day")}>
                  <h3 className={cx("nudge-day-head")}>
                    {g.label}
                    {!partial && (
                      <span className={cx("nudge-muted")}>
                        {fill(l.countSent, { n: sent }, locale)}
                        {bad > 0 && `, ${fill(l.toCheck, { n: bad }, locale)}`}
                      </span>
                    )}
                  </h3>
                  <ul className={cx("nudge-list")}>
                    {g.rows.map((r) => (
                      <li key={r.id}>
                        <button
                          type="button"
                          ref={(el) => {
                            if (el) rowButtons.current.set(r.id, el);
                            else rowButtons.current.delete(r.id);
                          }}
                          className={cx("nudge-send")}
                          aria-pressed={r.id === selected}
                          onClick={() => setSelected(r.id === selected ? null : r.id)}
                        >
                          <time className={cx("nudge-send-time")} dateTime={new Date(r.createdAt).toISOString()}>
                            {time(r.createdAt)}
                          </time>
                          <span className={cx("nudge-two")}>
                            <span className={cx("nudge-trunc")}>{r.to}</span>
                            <OrganizationLine id={r.organizationId} name={r.organizationName} l={l} />
                          </span>
                          <span className={cx("nudge-two")}>
                            <span className={cx("nudge-trunc")}>
                              <Subject row={r} l={l} />
                            </span>
                            <span className={cx("nudge-faint")}>{stepText(r)}</span>
                          </span>
                          <Status status={shownStatus(r)} l={l} />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            <div className={cx("nudge-pager")}>
              <span className={cx("nudge-muted")}>
                {offset + 1}-{Math.min(offset + PAGE, total)} {l.of} {total}
              </span>
              {total > PAGE && (
                <>
                  <button
                    type="button"
                    className={cx("nudge-btn")}
                    disabled={offset === 0}
                    onClick={() => setOffset(offset - PAGE)}
                  >
                    {l.previous}
                  </button>
                  <button
                    type="button"
                    className={cx("nudge-btn")}
                    disabled={offset + PAGE >= total}
                    onClick={() => setOffset(offset + PAGE)}
                  >
                    {l.next}
                  </button>
                </>
              )}
            </div>
          </>
        )}
      </div>

      {row && (
        <SendDetail
          row={row}
          l={l}
          locale={locale}
          stepText={stepText(row)}
          after={find(row.sequence, row.step).step?.after}
          suppressed={Boolean(suppressed[row.userId])}
          failure={failure?.id === row.id ? failure.message : null}
          onSuppress={() => suppress(row)}
          onClose={close}
        />
      )}
    </div>
  );
}

/**
 * One send in detail: its status and what it means, its recipient, provider id and attempts, and a timeline read
 * from its row (due, claimed, accepted or refused). Its heading takes the focus when it opens; Escape closes it.
 * @returns The panel.
 */
function SendDetail({
  row,
  l,
  locale,
  stepText,
  after,
  suppressed,
  failure,
  onSuppress,
  onClose,
}: {
  row: SendInfo;
  l: Labels;
  locale: string | undefined;
  stepText: string;
  after: Duration | undefined;
  suppressed: boolean;
  failure: string | null;
  onSuppress: () => void;
  onClose: () => void;
}) {
  const cx = useCx();
  const shown = shownStatus(row);
  const heading = useRef<HTMLHeadingElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the focus moves when another send opens.
  useEffect(() => heading.current?.focus(), [row.id]);
  useEffect(() => {
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [onClose]);
  const at = (d: string | Date) => new Date(d).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const clock = (d: string | Date) =>
    new Date(d).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const attempts = row.attempts ?? 1;
  const hardFail = shown === "failed" && (row.retryable === false || attempts >= MAX_ATTEMPTS);
  const events: { tone: string; label: string; time?: string }[] = [];
  if (row.anchor && after) {
    const dueAt = new Date(new Date(row.anchor).getTime() + parseDuration(after));
    events.push({ tone: "idle", label: fill(l.eventDue, { delay: durationText(after, locale) }), time: clock(dueAt) });
  }
  if (shown === "dry_run") events.push({ tone: "idle", label: l.eventDryRun, time: clock(row.createdAt) });
  else events.push({ tone: "ok", label: l.eventClaimed, time: clock(row.createdAt) });
  if (shown === "sent")
    events.push({ tone: "ok", label: l.eventSent, ...(row.sentAt ? { time: clock(row.sentAt) } : {}) });
  if (shown === "failed") {
    events.push({ tone: "bad", label: fill(l.eventFailed, { error: row.error || "?" }) });
    events.push({ tone: "idle", label: hardFail ? l.eventNotRetried : l.eventRetry });
  }
  if (shown === "stuck") events.push({ tone: "warn", label: l.eventStuck });

  return (
    <aside className={cx("nudge-detail")} aria-label={row.subject || stepText}>
      <div className={cx("nudge-detail-head")}>
        <div className={cx("nudge-two")}>
          <Status status={shown} l={l} />
          <h3 className={cx("nudge-detail-title")} ref={heading} tabIndex={-1}>
            <Subject row={row} l={l} />
          </h3>
          <span className={cx("nudge-muted")}>{stepText}</span>
        </div>
        <button type="button" className={cx("nudge-icon-btn")} aria-label={l.close} onClick={onClose}>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
      </div>

      {hardFail && (
        <div className={cx("nudge-callout nudge-callout--bad")}>
          <span>{l.noteFailed}</span>
          <button
            type="button"
            className={cx("nudge-btn nudge-btn--danger")}
            disabled={suppressed}
            onClick={onSuppress}
          >
            {suppressed ? l.suppressed : l.suppressAddress}
          </button>
          {failure && (
            <span className={cx("nudge-bad")} role="alert">
              {failure}
            </span>
          )}
        </div>
      )}
      {shown === "stuck" && <div className={cx("nudge-callout nudge-callout--warn")}>{l.noteStuck}</div>}

      <dl className={cx("nudge-props")}>
        <dt>{l.to}</dt>
        <dd>
          {row.to}
          <OrganizationLine id={row.organizationId} name={row.organizationName} l={l} />
        </dd>
        <dt>{l.when}</dt>
        <dd>{at(row.createdAt)}</dd>
        <dt>{l.providerId}</dt>
        <dd>{row.providerId ? <code className={cx("nudge-id")}>{row.providerId}</code> : l.none}</dd>
        {shown !== "dry_run" && (
          <>
            <dt>{l.attempts}</dt>
            <dd>{fill(l.attemptsOf, { n: attempts, max: MAX_ATTEMPTS })}</dd>
          </>
        )}
      </dl>

      <div>
        <h4 className={cx("nudge-field-label")}>{l.whatHappened}</h4>
        <ol className={cx("nudge-list nudge-timeline")}>
          {events.map((e) => (
            <li key={e.label} className={cx(`nudge-event nudge-event--${e.tone}`)}>
              <span className={cx("nudge-dot")} aria-hidden="true" />
              <span>{e.label}</span>
              <span className={cx("nudge-faint")}>{e.time ?? ""}</span>
            </li>
          ))}
        </ol>
      </div>
    </aside>
  );
}
