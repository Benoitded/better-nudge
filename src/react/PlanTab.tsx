import type { SkipReason } from "../types";
import { useNudgePlan } from "./hooks";
import type { Labels } from "./labels";
import { ago, Loaded, OrganizationLine, type TabProps, useCx, useSequenceNames } from "./shared";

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
 * The next run, read only: one table with, per sequence, how many emails are due and why the others would be
 * skipped (a column per reason that occurs), then the emails due (the first 500), "dry run" when their sequence
 * only records them.
 * @param client - The admin client.
 * @param l - The labels.
 * @param now - The reference date for "due since".
 * @param locale - The BCP 47 tag of the relative times (optional).
 * @returns The plan tab.
 */
export function PlanTab({ client, l, now, locale }: TabProps) {
  const plan = useNudgePlan(client);
  const cx = useCx();
  const { name } = useSequenceNames(client);
  const labels = countLabel(l);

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
        return (
          <>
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
                  {Object.entries(counts).map(([sequence, c]) => (
                    <tr key={sequence}>
                      <th scope="row">{name(sequence)}</th>
                      {errors[sequence] ? (
                        <td colSpan={kinds.length} className={cx("nudge-bad")} role="alert">
                          {errors[sequence]}
                        </td>
                      ) : (
                        kinds.map((k) => (
                          <td key={k} className={cx(`nudge-num${c[k] ? "" : " nudge-zero"}`)}>
                            {c[k] ?? 0}
                          </td>
                        ))
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 0 && (
              <>
                <h3 className={cx("nudge-subtitle")}>{l.dueEmails}</h3>
                <div className={cx("nudge-scroll")}>
                  <table className={cx("nudge-table nudge-table--stack")}>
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
                        <tr key={`${r.sequence}:${r.step}:${r.organizationId ?? ""}:${r.userId}`}>
                          <td data-label={l.email}>
                            {r.email ?? <span className={cx("nudge-muted")}>{l.noEmail}</span>}
                            <OrganizationLine id={r.organizationId} name={r.organizationName} l={l} />
                          </td>
                          <td data-label={l.sequence}>{name(r.sequence)}</td>
                          <td data-label={l.step}>
                            <code className={cx("nudge-id")}>{r.step}</code>
                          </td>
                          <td className={cx("nudge-nowrap")} data-label={l.dueSince}>
                            <time dateTime={r.dueAt}>{ago(r.dueAt, now, locale, l.justNow)}</time>
                          </td>
                          <td className={cx("nudge-nowrap")} data-label={l.mode}>
                            {r.mode === "dry_run" ? (
                              <span className={cx("nudge-muted")}>{l.modeDryRun}</span>
                            ) : (
                              <span className={cx("nudge-good")}>{l.willSend}</span>
                            )}
                          </td>
                        </tr>
                      ))}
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
