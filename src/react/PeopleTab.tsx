import { type FormEvent, useState } from "react";
import { useNudgePerson } from "./hooks";
import { shownStatus, statusLabels, statusTone } from "./SendsTab";
import {
  errorMessage,
  Loaded,
  OrganizationLine,
  type TabProps,
  unsubscribeWords,
  useCx,
  useSequenceNames,
} from "./shared";

/**
 * Looks a person up by email: who they are, their unsubscribes (each can be undone), their sends, "Unsubscribe from
 * all", "Suppress" (confirmed inline) and a JSON export of the admin view of the record.
 * @param client - The admin client.
 * @param l - The labels.
 * @param locale - The BCP 47 tag of the dates (optional).
 * @returns The people tab.
 */
export function PeopleTab({ client, l, locale }: TabProps) {
  const [draft, setDraft] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const person = useNudgePerson(client);
  const cx = useCx();
  const { name } = useSequenceNames(client);
  const words = unsubscribeWords(l, name);
  const statusLabel = statusLabels(l);
  const when = (d: string | Date) => new Date(d).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });
  const day = (d: string | Date) => new Date(d).toLocaleDateString(locale, { dateStyle: "medium" });

  const find = (e: FormEvent) => {
    e.preventDefault();
    setFailure(null);
    setConfirming(false);
    person.lookup(draft);
  };
  const act = (action: Promise<void>) => {
    setFailure(null);
    setConfirming(false);
    action.catch((err) => setFailure(errorMessage(err)));
  };
  const download = (record: object, id: string) => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${id}.json`;
    // Firefox only follows a link that is in the document; the URL is revoked once the download has started.
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };

  return (
    <>
      <form className={cx("nudge-search")} onSubmit={find}>
        <label className={cx("nudge-search-field")}>
          <span className={cx("nudge-sr")}>{l.emailAddress}</span>
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" aria-hidden="true">
            <circle cx="7" cy="7" r="4.5" />
            <path d="M10.5 10.5L14 14" />
          </svg>
          <input
            className={cx("nudge-input")}
            type="email"
            placeholder={l.emailAddress}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            required
          />
        </label>
        <button type="submit" className={cx("nudge-btn")}>
          {l.find}
        </button>
      </form>
      {failure && (
        <p className={cx("nudge-note nudge-note--error")} role="alert">
          {failure}
        </p>
      )}
      {person.email && (
        <Loaded query={person} l={l} isEmpty={(d) => d === null}>
          {(record) =>
            record && (
              <>
                <div className={cx("nudge-person")}>
                  <div className={cx("nudge-person-who")}>
                    <h3>{record.user.name || record.user.email}</h3>
                    <p className={cx("nudge-muted")}>
                      {record.user.name ? `${record.user.email} · ` : ""}
                      {l.signedUp}{" "}
                      <time dateTime={new Date(record.user.createdAt).toISOString()}>{day(record.user.createdAt)}</time>
                    </p>
                  </div>
                  {!confirming && (
                    <div className={cx("nudge-actions")}>
                      <button
                        type="button"
                        className={cx("nudge-btn")}
                        onClick={() => download(record, record.user.id)}
                      >
                        {l.exportJson}
                      </button>
                      {!record.unsubscribes.some((u) => u.scope === "all") && (
                        <button
                          type="button"
                          className={cx("nudge-btn")}
                          onClick={() => act(person.unsubscribe("all"))}
                        >
                          {l.unsubscribeAll}
                        </button>
                      )}
                      {!record.unsubscribes.some((u) => u.scope === "suppressed") && (
                        <button
                          type="button"
                          className={cx("nudge-btn nudge-btn--danger")}
                          onClick={() => setConfirming(true)}
                        >
                          {l.suppress}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {confirming && (
                  <div className={cx("nudge-confirm nudge-confirm--danger")}>
                    <span>{l.confirmSuppress}</span>
                    <button
                      type="button"
                      className={cx("nudge-btn nudge-btn--danger-solid")}
                      onClick={() => act(person.suppress())}
                    >
                      {l.confirm}
                    </button>
                    <button type="button" className={cx("nudge-btn")} onClick={() => setConfirming(false)}>
                      {l.cancel}
                    </button>
                  </div>
                )}

                <h3 className={cx("nudge-subtitle")}>{l.unsubscribes}</h3>
                {record.unsubscribes.length === 0 ? (
                  <p className={cx("nudge-note")}>{l.empty}</p>
                ) : (
                  <div className={cx("nudge-scroll")}>
                    <table className={cx("nudge-table nudge-table--stack")}>
                      <thead>
                        <tr>
                          <th>{l.scope}</th>
                          <th>{l.reason}</th>
                          <th>{l.date}</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {record.unsubscribes.map((u) => (
                          <tr key={u.scope}>
                            <td className={cx(u.scope === "suppressed" && "nudge-bad")} data-label={l.scope}>
                              {words.scope(u.scope)}
                            </td>
                            <td data-label={l.reason}>{words.reason(u.reason)}</td>
                            <td className={cx("nudge-nowrap")} data-label={l.date}>
                              {when(u.createdAt)}
                            </td>
                            <td className={cx("nudge-end")}>
                              <button
                                type="button"
                                className={cx("nudge-btn nudge-btn--quiet")}
                                onClick={() => act(person.resubscribe(u.scope))}
                              >
                                {l.resubscribe}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <h3 className={cx("nudge-subtitle")}>{l.sends}</h3>
                {record.sends.length === 0 ? (
                  <p className={cx("nudge-note")}>{l.empty}</p>
                ) : (
                  <div className={cx("nudge-scroll")}>
                    <table className={cx("nudge-table nudge-table--stack")}>
                      <thead>
                        <tr>
                          <th>{l.date}</th>
                          <th>{l.sequence}</th>
                          <th>{l.step}</th>
                          <th>{l.status}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {record.sends.map((r) => {
                          const shown = shownStatus(r);
                          return (
                            <tr key={r.id}>
                              <td className={cx("nudge-nowrap")} data-label={l.date}>
                                {when(r.createdAt)}
                              </td>
                              <td data-label={l.sequence}>
                                {name(r.sequence)}
                                <OrganizationLine id={r.organizationId} name={r.organizationName} l={l} />
                              </td>
                              <td data-label={l.step}>
                                <code className={cx("nudge-id")}>{r.step}</code>
                              </td>
                              <td className={cx(`nudge-nowrap ${statusTone[shown]}`)} data-label={l.status}>
                                {statusLabel[shown]}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
                <p className={cx("nudge-footnote")}>{l.exportNote}</p>
              </>
            )
          }
        </Loaded>
      )}
    </>
  );
}
