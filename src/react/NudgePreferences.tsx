import { useState } from "react";
import { useNudgePreferences } from "./hooks";
import type { Labels } from "./labels";
import { errorMessage, labelsFor, type NudgePreferencesClient, type PreferencesInfo, schemeAttr } from "./shared";

export interface NudgePreferencesProps {
  client: NudgePreferencesClient;
  /** The token of an email link (`?t=`): lets a signed-out person opt out, never back in. */
  token?: string;
  labels?: Partial<Labels>;
  /** "fr" (or fr-*) defaults the labels to French (default: English, optional). */
  locale?: string;
  /** Renders without the `nudge-` classes, so the stylesheet has no effect: bring your own CSS (optional). */
  unstyled?: boolean;
  /** "light" or "dark" pins the palette; "system" (default) follows a `data-theme` or `.dark` / `.light` ancestor, else the OS (optional). */
  colorScheme?: "light" | "dark" | "system";
}

/**
 * The preferences of one person: one switch for all reminder emails and one per sequence they may opt out of. Each
 * switch saves at once.
 * Import `better-nudge/react/styles.css` once for its look.
 * @param client - A Better Auth client with `nudgeClient()` (or anything with the same `nudge.preferences` calls).
 * @param token - The token of an email link, when the person is not signed in (optional).
 * @param labels - Replaces some of the strings (optional).
 * @param locale - Picks the French labels when it starts with "fr" (optional).
 * @param unstyled - Drops the `nudge-` classes (default: false, optional).
 * @param colorScheme - "light", "dark" or "system" (default: "system", optional).
 * @returns The preferences.
 */
export function NudgePreferences({
  client,
  token,
  labels,
  locale,
  unstyled = false,
  colorScheme,
}: NudgePreferencesProps) {
  const l = labelsFor(locale, labels);
  const prefs = useNudgePreferences(client, { token });
  const [failure, setFailure] = useState<string | null>(null);
  // One request at a time: a second click before the answer would race it.
  const busy = prefs.updating;
  const cx = (c: string) => (unstyled ? undefined : c);

  const toggle = async (scope: string, subscribed: boolean) => {
    setFailure(null);
    try {
      await prefs.update(scope, subscribed);
    } catch (err) {
      setFailure(errorMessage(err));
    }
  };

  const row = (p: PreferencesInfo, id: string, label: string, subscribed: boolean, locked: boolean, hint?: string) => {
    // Without a session a row that is off stays off: the link may only unsubscribe.
    const disabled = busy || locked || (!subscribed && !p.canResubscribe);
    return (
      <li key={id} className={cx("nudge-pref")}>
        <label className={cx("nudge-pref-label")}>
          <span className={cx("nudge-pref-text")}>
            {label}
            {hint && <small>{hint}</small>}
            {!subscribed && !p.canResubscribe && !locked && <small>{l.prefsSignIn}</small>}
          </span>
          <input
            type="checkbox"
            className={cx("nudge-switch")}
            checked={subscribed}
            disabled={disabled}
            onChange={(e) => toggle(id, e.target.checked)}
          />
        </label>
      </li>
    );
  };

  if (prefs.loading || prefs.error || !prefs.data || prefs.data.suppressed)
    return (
      <div className={cx("nudge-prefs")} data-nudge-scheme={schemeAttr(colorScheme)}>
        {prefs.loading ? (
          <p className={cx("nudge-note")}>{l.loading}</p>
        ) : prefs.error || !prefs.data ? (
          <p className={cx("nudge-note nudge-note--error")} role="alert">
            {prefs.error?.message}
          </p>
        ) : (
          <p className={cx("nudge-note")}>{l.prefsSuppressed}</p>
        )}
      </div>
    );
  const p = prefs.data;
  return (
    <div className={cx("nudge-prefs")} data-nudge-scheme={schemeAttr(colorScheme)}>
      <ul className={cx("nudge-list nudge-prefs-list")}>
        {row(p, "all", l.prefsAll, p.all, false)}
        {p.sequences.map((s) => row(p, s.id, s.label, p.all && s.subscribed, !p.all, s.description))}
      </ul>
      {failure && (
        <p className={cx("nudge-note nudge-note--error")} role="alert">
          {failure}
        </p>
      )}
    </div>
  );
}
