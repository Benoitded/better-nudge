import type { SkipReason } from "../types";
import type { Labels } from "./labels";
import { ago, Loaded, type TabProps, unwrap, useLoad } from "./shared";

const countLabel = (l: Labels): Record<SkipReason | "due", string> => ({
  due: l.due,
  already_sent: l.skipAlreadySent,
  unsubscribed: l.skipUnsubscribed,
  stopped: l.skipStopped,
  budget: l.skipBudget,
  not_eligible: l.skipNotEligible,
  no_recipient: l.skipNoRecipient,
  unstable_anchor: l.anchorUnstable,
  suppressed: l.skipSuppressed,
  outside_hours: l.skipOutsideHours,
  error: l.skipError,
});

/**
 * The next run, read only: per sequence how many emails are due and why the others would be skipped, then the
 * emails due (the first 500), labelled "dry run" when their sequence only records them.
 * @param client - The admin client.
 * @param l - The labels.
 * @param now - The reference date for "due since".
 * @param locale - The BCP 47 tag of the relative times (optional).
 * @returns The plan tab.
 */
export function PlanTab({ client, l, now, locale }: TabProps) {
  const [result] = useLoad(() => unwrap(client.nudge.admin.plan()), [client]);
  const labels = countLabel(l);
  const kinds = Object.keys(labels) as Array<SkipReason | "due">;

  return (
    <Loaded
      result={result}
      l={l}
      isEmpty={(d) =>
        d.rows.length === 0 &&
        Object.keys(d.errors).length === 0 &&
        Object.values(d.counts).every((c) => Object.keys(c).length === 0)
      }
    >
      {({ rows, counts, truncated, errors }) => (
        <>
          <ul className="nudge-list">
            {Object.entries(counts).map(([sequence, c]) => (
              <li key={sequence} className="nudge-seq">
                <div className="nudge-seq-head">
                  <span className="nudge-seq-id">{sequence}</span>
                  {errors[sequence] ? (
                    <span className="nudge-note--error" role="alert">
                      {errors[sequence]}
                    </span>
                  ) : (
                    <dl className="nudge-counts">
                      {kinds
                        .filter((k) => c[k])
                        .map((k) => (
                          <div key={k}>
                            <dt>{labels[k]}</dt>
                            <dd>{c[k]}</dd>
                          </div>
                        ))}
                    </dl>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {truncated && <p className="nudge-note">{l.planTruncated}</p>}
          {rows.length > 0 && (
            <div className="nudge-scroll">
              <table className="nudge-table">
                <thead>
                  <tr>
                    <th>{l.email}</th>
                    <th>{l.sequence}</th>
                    <th>{l.step}</th>
                    <th>{l.dueSince}</th>
                    <th>{l.mode}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={`${r.sequence}:${r.step}:${r.userId}`}>
                      <td>{r.email ?? <span className="nudge-muted">{l.noEmail}</span>}</td>
                      <td>{r.sequence}</td>
                      <td>{r.step}</td>
                      <td>
                        <time dateTime={r.dueAt}>{ago(r.dueAt, now, locale, l.justNow)}</time>
                      </td>
                      <td>
                        {r.mode === "dry_run" ? (
                          <span className="nudge-chip nudge-chip--dry_run">{l.modeDryRun}</span>
                        ) : (
                          <span className="nudge-chip nudge-chip--live">{l.willSend}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Loaded>
  );
}
