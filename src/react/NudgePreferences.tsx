import { useState } from "react";
import { frLabels } from "./fr";
import { defaultLabels, type Labels } from "./labels";
import { errorMessage, type NudgePreferencesClient, type PreferencesInfo, unwrap, useLoad } from "./shared";

export interface NudgePreferencesProps {
  client: NudgePreferencesClient;
  /** The token of an email link (`?t=`): lets a signed-out person opt out, never back in. */
  token?: string;
  labels?: Partial<Labels>;
  /** "fr" (or fr-*) defaults the labels to French (default: English, optional). */
  locale?: string;
}

/**
 * The preferences of one person: one checkbox for all reminder emails and one per sequence they may opt out of.
 * Import `better-nudge/react/styles.css` once for its look.
 * @param client - A Better Auth client with `nudgeClient()` (or anything with the same `nudge.preferences` calls).
 * @param token - The token of an email link, when the person is not signed in (optional).
 * @param labels - Replaces some of the strings (optional).
 * @param locale - Picks the French labels when it starts with "fr" (optional).
 * @returns The preferences.
 */
export function NudgePreferences({ client, token, labels, locale }: NudgePreferencesProps) {
  const l = { ...(locale?.toLowerCase().startsWith("fr") ? frLabels : defaultLabels), ...labels };
  const query = token === undefined ? undefined : { query: { t: token } };
  const [result, patch] = useLoad(() => unwrap(client.nudge.preferences(query ?? { query: {} })), [client, token]);
  const [failure, setFailure] = useState<string | null>(null);
  // One request at a time: a second click before the answer would race it.
  const [busy, setBusy] = useState(false);

  const toggle = async (scope: string, subscribed: boolean) => {
    setFailure(null);
    setBusy(true);
    try {
      const next = await unwrap(
        query
          ? client.nudge.preferences.update({ scope, subscribed }, query)
          : client.nudge.preferences.update({ scope, subscribed }),
      );
      patch(() => next);
    } catch (err) {
      setFailure(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const row = (p: PreferencesInfo, id: string, label: string, subscribed: boolean, locked: boolean, hint?: string) => {
    // Without a session a row that is off stays off: the link may only unsubscribe.
    const disabled = busy || locked || (!subscribed && !p.canResubscribe);
    return (
      <li key={id} className="nudge-pref">
        <label className="nudge-pref-label">
          <input
            type="checkbox"
            checked={subscribed}
            disabled={disabled}
            onChange={(e) => toggle(id, e.target.checked)}
          />
          <span>
            {label}
            {hint && <small className="nudge-muted">{hint}</small>}
            {!subscribed && !p.canResubscribe && !locked && <small className="nudge-muted">{l.prefsSignIn}</small>}
          </span>
        </label>
      </li>
    );
  };

  if (result.state === "loading") return <p className="nudge-note">{l.loading}</p>;
  if (result.state === "error")
    return (
      <p className="nudge-note nudge-note--error" role="alert">
        {result.error}
      </p>
    );
  const p = result.data;
  if (p.suppressed) return <p className="nudge-note">{l.prefsSuppressed}</p>;
  return (
    <div className="nudge-prefs">
      <ul className="nudge-list">
        {row(p, "all", l.prefsAll, p.all, false)}
        {p.sequences.map((s) => row(p, s.id, s.label, p.all && s.subscribed, !p.all, s.description))}
      </ul>
      {failure && (
        <p className="nudge-note nudge-note--error" role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
