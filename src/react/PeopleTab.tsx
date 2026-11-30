import { type FormEvent, useState } from "react";
import { useNudgePerson } from "./hooks";
import { Status, Subject, shownStatus } from "./SendsTab";
import {
  delayLabel,
  errorMessage,
  fill,
  Loaded,
  OrganizationLine,
  type TabProps,
  unsubscribeWords,
  useAdminData,
  useCx,
} from "./shared";

/**
 * The initials of a name, or of an address when there is no name: "Camille Martin" is "CM".
 * @param name - The name, or the address.
 * @returns One or two letters.
 */
const initials = (name: string) =>
  name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join("");

/**
 * Looks a person up by email: who they are, their last emails, and what they receive, sequence by sequence, each
 * with Unsubscribe or Resubscribe. "Unsubscribe from all", "Suppress" (confirmed inline) and a JSON export of this
 * admin view.
 * @param client - The admin client.
 * @param l - The labels.
 * @param locale - The BCP 47 tag of the dates (optional).
 * @returns The people tab.
 */
export function PeopleTab({ client, l, locale }: TabProps) {
  const [draft, setDraft] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  // The inline confirmation open, if any: suppressing the address, or lifting its suppression.
  const [confirming, setConfirming] = useState<"suppress" | "lift" | null>(null);
  const person = useNudgePerson(client);
  const { list, name, find: findStep } = useAdminData();
  const cx = useCx();
  const words = unsubscribeWords(l, name);
  const day = (d: string | Date) => new Date(d).toLocaleDateString(locale, { dateStyle: "medium" });

  const find = (e: FormEvent) => {
    e.preventDefault();
    setFailure(null);
    setConfirming(null);
    person.lookup(draft);
  };
  const act = (action: Promise<void>) => {
    setFailure(null);
    setConfirming(null);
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
    <div className={cx("nudge-people")}>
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
            placeholder={l.findPlaceholder}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            required
          />
        </label>
        <button type="submit" className={cx("nudge-btn nudge-btn--primary")}>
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
          {(record) => {
            if (!record) return null;
            const scopes = new Map(record.unsubscribes.map((u) => [u.scope, u]));
            const suppressed = scopes.get("suppressed");
            const all = scopes.get("all");
            const unsubText = (scope: string) => {
              const u = scopes.get(scope);
              return u ? fill(l.unsubscribedMeta, { reason: words.reason(u.reason), date: day(u.createdAt) }) : "";
            };
            const known = new Set(list.map((s) => s.id));
            const receives = [
              ...(all
                ? [{ id: "all", label: l.scopeAll, meta: unsubText("all"), action: "resubscribe" as const }]
                : []),
              ...list.map((s) => {
                const marketing = s.steps.some((st) => st.category === "marketing");
                const own = scopes.has(s.id);
                return {
                  id: s.id,
                  label: s.label ?? s.id,
                  meta: suppressed
                    ? l.blockedSuppressed
                    : own
                      ? unsubText(s.id)
                      : all && marketing
                        ? l.blockedAll
                        : marketing
                          ? l.subscribed
                          : l.alwaysSent,
                  action:
                    suppressed || (all && marketing && !own)
                      ? null
                      : own
                        ? ("resubscribe" as const)
                        : ("unsubscribe" as const),
                };
              }),
              // An unsubscribe from a sequence the config no longer has can still be undone.
              ...record.unsubscribes
                .filter((u) => u.scope !== "all" && u.scope !== "suppressed" && !known.has(u.scope))
                .map((u) => ({
                  id: u.scope,
                  label: u.scope,
                  meta: unsubText(u.scope),
                  action: "resubscribe" as const,
                })),
            ];
            const who = record.user.name || record.user.email;
            return (
              <>
                <div className={cx("nudge-person")}>
                  <span className={cx("nudge-initials")} aria-hidden="true">
                    {initials(who)}
                  </span>
                  <div className={cx("nudge-person-who")}>
                    <h3>
                      {who}
                      {suppressed && <span className={cx("nudge-bad nudge-strong")}>{l.suppressed}</span>}
                    </h3>
                    <p className={cx("nudge-muted")}>
                      {record.user.name ? `${record.user.email} · ` : ""}
                      {l.signedUp}{" "}
                      <time dateTime={new Date(record.user.createdAt).toISOString()}>{day(record.user.createdAt)}</time>
                      {record.user.emailVerified !== undefined &&
                        ` · ${record.user.emailVerified ? l.verified : l.notVerified}`}
                    </p>
                  </div>
                  <div className={cx("nudge-actions")}>
                    <button type="button" className={cx("nudge-btn")} onClick={() => download(record, record.user.id)}>
                      {l.exportJson}
                    </button>
                    {!all && !suppressed && (
                      <button type="button" className={cx("nudge-btn")} onClick={() => act(person.unsubscribe("all"))}>
                        {l.unsubscribeAll}
                      </button>
                    )}
                    {suppressed ? (
                      <button
                        type="button"
                        className={cx("nudge-btn")}
                        aria-expanded={confirming === "lift"}
                        onClick={() => setConfirming("lift")}
                      >
                        {l.liftSuppression}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={cx("nudge-btn nudge-btn--danger")}
                        aria-expanded={confirming === "suppress"}
                        onClick={() => setConfirming("suppress")}
                      >
                        {l.suppress}
                      </button>
                    )}
                  </div>
                </div>
                {confirming && (
                  <div className={cx("nudge-confirm nudge-confirm--danger")}>
                    <span>
                      {fill(confirming === "lift" ? l.confirmLift : l.confirmSuppress, { email: record.user.email })}
                    </span>
                    <button
                      type="button"
                      className={cx("nudge-btn nudge-btn--quiet")}
                      onClick={() => setConfirming(null)}
                    >
                      {l.cancel}
                    </button>
                    <button
                      type="button"
                      className={cx("nudge-btn nudge-btn--danger-solid")}
                      onClick={() => act(confirming === "lift" ? person.resubscribe("suppressed") : person.suppress())}
                    >
                      {confirming === "lift" ? l.liftSuppression : l.suppress}
                    </button>
                  </div>
                )}

                <div className={cx("nudge-columns")}>
                  <section>
                    <h4 className={cx("nudge-col-title")}>{l.emails}</h4>
                    {record.sends.length === 0 ? (
                      <p className={cx("nudge-note")}>{l.empty}</p>
                    ) : (
                      <ul className={cx("nudge-list nudge-rows")}>
                        {record.sends.map((r) => {
                          const step = findStep(r.sequence, r.step).step;
                          return (
                            <li key={r.id} className={cx("nudge-row")}>
                              <span className={cx("nudge-two")}>
                                <span>
                                  <Subject row={r} l={l} />
                                </span>
                                <span className={cx("nudge-faint")}>
                                  {name(r.sequence)} · {step ? delayLabel(step.after, l.day) : r.step} ·{" "}
                                  {day(r.createdAt)}
                                </span>
                                <OrganizationLine id={r.organizationId} name={r.organizationName} l={l} />
                              </span>
                              <Status status={shownStatus(r)} l={l} />
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                  <section>
                    <h4 className={cx("nudge-col-title")}>{l.receives}</h4>
                    <ul className={cx("nudge-list nudge-rows")}>
                      {receives.map((r) => (
                        <li key={r.id} className={cx("nudge-row")}>
                          <span className={cx("nudge-two")}>
                            <span>{r.label}</span>
                            <span className={cx("nudge-faint")}>{r.meta}</span>
                          </span>
                          {r.action && (
                            <button
                              type="button"
                              className={cx("nudge-link")}
                              aria-label={`${r.action === "unsubscribe" ? l.unsubscribe : l.resubscribe}${l.labelValueSeparator}${r.label}`}
                              onClick={() =>
                                act(r.action === "unsubscribe" ? person.unsubscribe(r.id) : person.resubscribe(r.id))
                              }
                            >
                              {r.action === "unsubscribe" ? l.unsubscribe : l.resubscribe}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                </div>
                <p className={cx("nudge-footnote")}>{l.exportNote}</p>
              </>
            );
          }}
        </Loaded>
      )}
    </div>
  );
}
