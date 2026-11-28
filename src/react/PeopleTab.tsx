import { type FormEvent, useState } from "react";
import { chip, shownStatus, statusLabels } from "./SendsTab";
import { errorMessage, Loaded, type TabProps, unwrap, useLoad } from "./shared";

/**
 * Looks a person up by email: their sends, their unsubscribes (each can be undone), "Unsubscribe from all" and
 * "Suppress" (confirmed inline), and a JSON export of the admin view of the record.
 * @param client - The admin client.
 * @param l - The labels.
 * @param locale - The BCP 47 tag of the dates (optional).
 * @returns The people tab.
 */
export function PeopleTab({ client, l, locale }: TabProps) {
  const [draft, setDraft] = useState("");
  const [email, setEmail] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [result] = useLoad(
    () => (email ? unwrap(client.nudge.admin.user({ query: { email } })) : Promise.resolve(null)),
    [client, email, reload],
  );
  const statusLabel = statusLabels(l);
  const when = (d: string | Date) => new Date(d).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

  const find = (e: FormEvent) => {
    e.preventDefault();
    setFailure(null);
    setConfirming(false);
    setEmail(draft.trim());
  };
  const act = (userId: string, scope: string, subscribed: boolean) => {
    setFailure(null);
    setConfirming(false);
    unwrap(client.nudge.admin.unsubscribe({ userId, scope, subscribed })).then(
      () => setReload((n) => n + 1),
      (err) => setFailure(errorMessage(err)),
    );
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
      <form className="nudge-toolbar" onSubmit={find}>
        <label className="nudge-field">
          <span>{l.emailAddress}</span>
          <input
            className="nudge-input"
            type="email"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            required
          />
        </label>
        <button type="submit" className="nudge-btn nudge-btn--primary">
          {l.find}
        </button>
      </form>
      {failure && (
        <p className="nudge-note nudge-note--error" role="alert">
          {failure}
        </p>
      )}
      {email && (
        <Loaded result={result} l={l} isEmpty={(d) => d === null}>
          {(record) =>
            record && (
              <>
                <dl className="nudge-counts">
                  <div>
                    <dt>{l.email}</dt>
                    <dd>{record.user.email}</dd>
                  </div>
                  <div>
                    <dt>{l.name}</dt>
                    <dd>{record.user.name ?? ""}</dd>
                  </div>
                  <div>
                    <dt>{l.signedUp}</dt>
                    <dd>{when(record.user.createdAt)}</dd>
                  </div>
                </dl>
                <div className="nudge-toolbar">
                  {!record.unsubscribes.some((u) => u.scope === "all") && (
                    <button type="button" className="nudge-btn" onClick={() => act(record.user.id, "all", false)}>
                      {l.unsubscribeAll}
                    </button>
                  )}
                  {!record.unsubscribes.some((u) => u.scope === "suppressed") && !confirming && (
                    <button type="button" className="nudge-btn" onClick={() => setConfirming(true)}>
                      {l.suppress}
                    </button>
                  )}
                  <button type="button" className="nudge-btn" onClick={() => download(record, record.user.id)}>
                    {l.exportJson}
                  </button>
                </div>
                {confirming && (
                  <div className="nudge-confirm">
                    <span>{l.confirmSuppress}</span>
                    <button
                      type="button"
                      className="nudge-btn nudge-btn--primary"
                      onClick={() => act(record.user.id, "suppressed", false)}
                    >
                      {l.confirm}
                    </button>
                    <button type="button" className="nudge-btn" onClick={() => setConfirming(false)}>
                      {l.cancel}
                    </button>
                  </div>
                )}
                <p className="nudge-note">{l.exportNote}</p>
                <h3 className="nudge-subtitle">{l.unsubscribes}</h3>
                {record.unsubscribes.length === 0 ? (
                  <p className="nudge-note">{l.empty}</p>
                ) : (
                  <div className="nudge-scroll">
                    <table className="nudge-table">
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
                            <td>{u.scope}</td>
                            <td>{u.reason}</td>
                            <td className="nudge-nowrap">{when(u.createdAt)}</td>
                            <td>
                              <button
                                type="button"
                                className="nudge-btn"
                                onClick={() => act(record.user.id, u.scope, true)}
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
                <h3 className="nudge-subtitle">{l.sends}</h3>
                {record.sends.length === 0 ? (
                  <p className="nudge-note">{l.empty}</p>
                ) : (
                  <div className="nudge-scroll">
                    <table className="nudge-table">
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
                              <td className="nudge-nowrap">{when(r.createdAt)}</td>
                              <td>{r.sequence}</td>
                              <td>{r.step}</td>
                              <td>
                                <span className={`nudge-chip nudge-chip--${chip[shown]}`}>{statusLabel[shown]}</span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )
          }
        </Loaded>
      )}
    </>
  );
}
