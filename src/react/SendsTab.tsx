import { useState } from "react";
import type { SendStatus } from "../types";
import { useNudgeSends } from "./hooks";
import type { Labels } from "./labels";
import { Loaded, OrganizationLine, type SendInfo, type TabProps, useCx, useSequenceNames } from "./shared";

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

/** The colour of each shown status: red only for what needs a look, gray for what did not go out. */
export const statusTone: Record<Shown, string> = {
  sent: "",
  dry_run: "nudge-muted",
  failed: "nudge-bad",
  claimed: "nudge-muted",
  stuck: "nudge-bad",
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
  const { list, name } = useSequenceNames(client);
  const sends = useNudgeSends(client, { sequence, status, offset, limit: PAGE });
  const cx = useCx();
  const statusLabel = statusLabels(l);
  const total = sends.data?.total ?? 0;

  return (
    <>
      <div className={cx("nudge-toolbar")}>
        <label className={cx("nudge-filter")}>
          <span>{l.sequence}</span>
          <select
            className={cx("nudge-select")}
            value={sequence}
            onChange={(e) => {
              setSequence(e.target.value);
              setOffset(0);
            }}
          >
            <option value="">{l.all}</option>
            {list.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label ?? s.id}
              </option>
            ))}
          </select>
        </label>
        <label className={cx("nudge-filter")}>
          <span>{l.status}</span>
          <select
            className={cx("nudge-select")}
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
      <Loaded query={sends} l={l} isEmpty={(d) => d.rows.length === 0}>
        {({ rows }) => (
          <>
            <div className={cx("nudge-scroll")}>
              <table className={cx("nudge-table nudge-table--stack")}>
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
                        <td className={cx("nudge-nowrap")} data-label={l.date}>
                          <time dateTime={at.toISOString()}>
                            {at.toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" })}
                          </time>
                        </td>
                        <td data-label={l.to}>
                          {r.to}
                          <OrganizationLine id={r.organizationId} name={r.organizationName} l={l} />
                        </td>
                        <td data-label={l.sequence}>{name(r.sequence)}</td>
                        <td data-label={l.step}>
                          <code className={cx("nudge-id")}>{r.step}</code>
                        </td>
                        <td className={cx(`nudge-nowrap ${statusTone[shown]}`)} data-label={l.status}>
                          {statusLabel[shown]}
                        </td>
                        <td data-label={l.error}>
                          {r.error && (
                            <span className={cx("nudge-trunc nudge-muted")} title={r.error}>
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
      </Loaded>
    </>
  );
}
