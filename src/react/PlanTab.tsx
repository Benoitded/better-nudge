import type { SkipReason } from "../types";
import type { Labels } from "./labels";
import { ago, delayLabel, Fill, Loaded, OrganizationLine, type TabProps, useAdminData, useCx } from "./shared";

type Kind = SkipReason | "due";

const countLabel = (l: Labels): Record<Kind, string> => ({
  due: l.due,
  already_sent: l.skipAlreadySent,
  unsubscribed: l.skipUnsubscribed,
  stopped: l.skipStopped,
  budget: l.skipBudget,
  not_eligible: l.skipNotEligible,
  no_recipient: l.skipNoRecipient,
  unverified: l.skipUnverified,
  unstable_anchor: l.anchorUnstable,
  suppressed: l.skipSuppressed,
  outside_hours: l.skipOutsideHours,
  error: l.skipError,
});

/**
 * The next run, read only: a sentence with how many emails are due live and in dry run, a table with, per sequence,
 * how many are due and why the others would be skipped (a column per reason that occurs), then the emails due (the
 * first 500), in the order the run takes them.
 * @param l - The labels.
 * @param now - The reference date for "due since".
 * @param locale - The BCP 47 tag of the relative times (optional).
 * @returns The plan tab.
 */
export function PlanTab({ l, now, locale }: TabProps) {
  const { plan, name, find, list } = useAdminData();
  const cx = useCx();
  const labels = countLabel(l);
  if (!plan) return null;

  return (
    <Loaded
      query={plan}
      l={l}
      isEmpty={(d) =>
        d.rows.length === 0 &&
        Object.keys(d.errors).length === 0 &&
        Object.values(d.counts).every((c) => Object.keys(c).length === 0)
      }
    >
      {({ rows, counts, truncated, errors }) => {
        // "Due" always, then only the reasons some sequence has: the columns stay the same from row to row.
        const kinds = (Object.keys(labels) as Kind[]).filter(
          (k) => k === "due" || Object.values(counts).some((c) => c[k]),
        );
        const mode = (id: string) => list.find((s) => s.id === id)?.mode;
        const due = (m: string) =>
          Object.entries(counts).reduce((n, [id, c]) => n + (mode(id) === m ? (c.due ?? 0) : 0), 0);
        return (
          <>
            <p className={cx("nudge-summary")}>
              <Fill label={l.planSummary} values={{ n: due("live"), dry: due("dry_run") }} locale={locale} />
            </p>
            <div className={cx("nudge-scroll")}>
              <table className={cx("nudge-table")}>
                <thead>
                  <tr>
                    <th>{l.sequence}</th>
                    {kinds.map((k) => (
                      <th key={k} className={cx("nudge-num")}>
                        {labels[k]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(counts).map(([sequence, c]) => {
                    const m = mode(sequence);
                    return (
                      <tr key={sequence}>
                        <th scope="row">
                          {name(sequence)}
                          {m && m !== "live" && (
                            <span className={cx("nudge-faint")}> {m === "off" ? l.modeOff : l.modeDryRun}</span>
                          )}
                        </th>
                        {errors[sequence] ? (
                          <td colSpan={kinds.length} className={cx("nudge-bad")} role="alert">
                            {errors[sequence]}
                          </td>
                        ) : (
                          kinds.map((k) => (
                            <td
                              key={k}
                              className={cx(`nudge-num${c[k] ? (k === "due" ? " nudge-strong" : "") : " nudge-faint"}`)}
                            >
                              {c[k] ?? 0}
                            </td>
                          ))
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {rows.length > 0 && (
              <>
                <h3 className={cx("nudge-subtitle")}>
                  {l.dueEmails} <span className={cx("nudge-muted")}>{l.dueEmailsNote}</span>
                </h3>
                <div className={cx("nudge-scroll")}>
                  <table className={cx("nudge-table nudge-table--stack")}>
                    <thead>
                      <tr>
                        <th>{l.to}</th>
                        <th>{l.sequence}</th>
                        <th>{l.email}</th>
                        <th>{l.dueSince}</th>
                        <th className={cx("nudge-num")}>{l.nextRun}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => {
                        const step = find(r.sequence, r.step).step;
                        return (
                          <tr key={`${r.sequence}:${r.step}:${r.organizationId ?? ""}:${r.userId}`}>
                            <td data-label={l.to}>
                              {r.email ?? <span className={cx("nudge-muted")}>{l.noEmail}</span>}
                              <OrganizationLine id={r.organizationId} name={r.organizationName} l={l} />
                            </td>
                            <td data-label={l.sequence}>{name(r.sequence)}</td>
                            <td data-label={l.email}>
                              {step && <span>{delayLabel(step.after, l.day)} </span>}
                              <code className={cx("nudge-id")}>{r.step}</code>
                            </td>
                            <td className={cx("nudge-nowrap nudge-muted")} data-label={l.dueSince}>
                              <time dateTime={r.dueAt}>{ago(r.dueAt, now, locale, l.justNow)}</time>
                            </td>
                            <td className={cx("nudge-nowrap nudge-num")} data-label={l.nextRun}>
                              {r.mode === "dry_run" ? (
                                <span className={cx("nudge-muted nudge-strong")}>{l.modeDryRun}</span>
                              ) : (
                                <span className={cx("nudge-good nudge-strong")}>{l.willSend}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
            {truncated && <p className={cx("nudge-note")}>{l.planTruncated}</p>}
          </>
        );
      }}
    </Loaded>
  );
}
