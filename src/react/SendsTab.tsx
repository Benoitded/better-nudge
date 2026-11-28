import { useState } from "react";
import type { SendStatus } from "../types";
import type { Labels } from "./labels";
import { Loaded, type SendInfo, type SendsQuery, type TabProps, unwrap, useLoad } from "./shared";

const PAGE = 50;
const STATUSES: SendStatus[] = ["sent", "dry_run", "failed", "claimed"];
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

export const chip: Record<Shown, string> = {
  sent: "live",
  dry_run: "dry_run",
  failed: "failed",
  claimed: "off",
  stuck: "failed",
};

/**
 * The send history, newest first, 50 per page, filtered by sequence and status. A row's error shows on hover.
 * @param client - The admin client.
 * @param l - The labels.
 * @param locale - The BCP 47 tag of the dates (optional).
 * @returns The sends tab.
 */
export function SendsTab({ client, l, locale }: TabProps) {
  const [sequence, setSequence] = useState("");
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const [seqs] = useLoad(() => unwrap(client.nudge.admin.sequences()), [client]);
  const [result] = useLoad(() => {
    const query: SendsQuery = { offset: String(offset), limit: String(PAGE) };
    if (sequence) query.sequence = sequence;
    if (status) query.status = status;
    return unwrap(client.nudge.admin.sends({ query }));
  }, [client, sequence, status, offset]);
  const statusLabel = statusLabels(l);
  const total = result.state === "ready" ? result.data.total : 0;

  return (
    <>
      <div className="nudge-toolbar">
        <label className="nudge-field">
          <span>{l.sequence}</span>
          <select
            className="nudge-select"
            value={sequence}
            onChange={(e) => {
              setSequence(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">{l.all}</option>
            {seqs.state === "ready" &&
              seqs.data.sequences.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.id}
                </option>
              ))}
          </select>
        </label>
        <label className="nudge-field">
          <span>{l.status}</span>
          <select
            className="nudge-select"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">{l.all}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel[s]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <Loaded result={result} l={l} isEmpty={(d) => d.rows.length === 0}>
        {({ rows }) => (
          <>
            <div className="nudge-scroll">
              <table className="nudge-table">
                <thead>
                  <tr>
                    <th>{l.date}</th>
                    <th>{l.to}</th>
                    <th>{l.sequence}</th>
                    <th>{l.step}</th>
                    <th>{l.status}</th>
                    <th>{l.error}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const shown = shownStatus(r);
                    const at = new Date(r.createdAt);
                    return (
                      <tr key={r.id}>
                        <td className="nudge-nowrap">
                          <time dateTime={at.toISOString()}>
                            {at.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                          </time>
                        </td>
                        <td>{r.to}</td>
                        <td>{r.sequence}</td>
                        <td>{r.step}</td>
                        <td>
                          <span className={`nudge-chip nudge-chip--${chip[shown]}`}>{statusLabel[shown]}</span>
                        </td>
                        <td>
                          {r.error && (
                            <span className="nudge-trunc" title={r.error}>
                              {r.error}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="nudge-pager">
              <span className="nudge-muted">
                {offset + 1}-{Math.min(offset + PAGE, total)} {l.of} {total}
              </span>
              <button
                type="button"
                className="nudge-btn"
                disabled={offset === 0}
                onClick={() => setOffset(offset - PAGE)}
              >
                {l.previous}
              </button>
              <button
                type="button"
                className="nudge-btn"
                disabled={offset + PAGE >= total}
                onClick={() => setOffset(offset + PAGE)}
              >
                {l.next}
              </button>
            </div>
          </>
        )}
      </Loaded>
    </>
  );
}
