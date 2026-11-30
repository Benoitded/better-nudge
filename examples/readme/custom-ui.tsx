import { frLabels, NudgeAdmin, NudgePlan, NudgePreferences, useNudgePreferences } from "better-nudge/react";
import "better-nudge/react/styles.css";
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
  if (loading) return <p>Loading…</p>;
  if (error) return <p role="alert">{error.message}</p>;
  return data?.sequences.map((s) => (
    <label key={s.id}>
      <input type="checkbox" checked={s.subscribed} disabled={updating} onChange={(e) => update(s.id, e.target.checked)} />
      {s.label}
    </label>
  ));
}

// Or keep the markup and drop the look: no nudge- class is rendered, style it your way.
export const Bare = () => <NudgeAdmin client={authClient} unstyled />;
