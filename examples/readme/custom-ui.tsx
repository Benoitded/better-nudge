import { frLabels, NudgeAdmin, NudgePlan, NudgePreferences, useNudgePreferences } from "better-nudge/react";
import "better-nudge/react/styles.css";
import { useState } from "react";
import { authClient } from "./client";

// 1. Drop-in: the whole admin, or one tab of it.
export const DropIn = () => <NudgeAdmin client={authClient} />;
export const PlanOnly = () => <NudgePlan client={authClient} />;

// 2. Theme: CSS variables on the component (or :root), and any string through labels.
export const Themed = () => (
  <div style={{ "--nudge-accent": "#6d28d9", "--nudge-radius": "12px" } as React.CSSProperties}>
    <NudgePreferences client={authClient} labels={{ ...frLabels, prefsAll: "Toutes nos relances" }} />
  </div>
);

// 3. Headless: the same data and actions, your markup.
export function MyPreferences({ token }: { token?: string }) {
  const { data, error, loading, update, updating } = useNudgePreferences(authClient, { token });
  const [refused, setRefused] = useState<string | null>(null);
  if (loading) return <p>Loading…</p>;
  if (error || !data) return <p role="alert">{error?.message}</p>;
  // update rolls back and rejects when the server refuses (a link token can only turn lists off).
  const set = (scope: string, on: boolean) => update(scope, on).catch((e: Error) => setRefused(e.message));
  return (
    <>
      <label>
        <input
          type="checkbox"
          checked={data.all}
          disabled={updating || (!data.all && !data.canResubscribe)}
          onChange={(e) => set("all", e.target.checked)}
        />
        All emails
      </label>
      {data.sequences.map((s) => (
        <label key={s.id}>
          {/* With "all" off nothing marketing is sent, whatever the list's own switch says. */}
          <input
            type="checkbox"
            checked={data.all && s.subscribed}
            disabled={updating || !data.all || (!s.subscribed && !data.canResubscribe)}
            onChange={(e) => set(s.id, e.target.checked)}
          />
          {s.label}
        </label>
      ))}
      {refused && <p role="alert">{refused}</p>}
    </>
  );
}

// Or keep the markup and drop the look: no nudge- class is rendered, style it your way.
export const Bare = () => <NudgeAdmin client={authClient} unstyled />;
