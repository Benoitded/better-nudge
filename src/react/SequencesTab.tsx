import { useState } from "react";
import type { Mode } from "../types";
import { PreviewFrame } from "./PreviewFrame";
import { errorMessage, Loaded, type TabProps, unwrap, useLoad } from "./shared";

const MODES: Mode[] = ["off", "dry_run", "live"];

/**
 * One row per sequence: its mode (going live asks first), its counts and its steps. A step opens its preview.
 * @param client - The admin client.
 * @param l - The labels.
 * @returns The sequences tab.
 */
export function SequencesTab({ client, l }: TabProps) {
  const [result, patch] = useLoad(() => unwrap(client.nudge.admin.sequences()), [client]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [open, setOpen] = useState<{ sequence: string; step: string } | null>(null);
  const modeLabel: Record<Mode, string> = { off: l.modeOff, dry_run: l.modeDryRun, live: l.modeLive };

  const setMode = async (sequence: string, mode: Mode) => {
    setConfirming(null);
    setRowError(null);
    try {
      await unwrap(client.nudge.admin.mode({ sequence, mode }));
      patch((d) => ({
        sequences: d.sequences.map((s) => (s.id === sequence ? { ...s, mode, source: "admin" as const } : s)),
      }));
    } catch (err) {
      setRowError({ id: sequence, message: errorMessage(err) });
    }
  };

  return (
    <Loaded result={result} l={l} isEmpty={(d) => d.sequences.length === 0}>
      {({ sequences }) => (
        <ul className="nudge-list">
          {sequences.map((s) => (
            <li key={s.id} className="nudge-seq">
              <div className="nudge-seq-head">
                <span className="nudge-seq-id">{s.id}</span>
                <select
                  className={`nudge-mode nudge-mode--${s.mode}`}
                  aria-label={`${l.mode}: ${s.id}`}
                  title={s.source === "admin" ? l.setByAdmin : undefined}
                  value={s.mode}
                  onChange={(e) => {
                    const mode = e.target.value as Mode;
                    if (mode === "live") setConfirming(s.id);
                    else void setMode(s.id, mode);
                  }}
                >
                  {MODES.map((m) => (
                    <option key={m} value={m}>
                      {modeLabel[m]}
                    </option>
                  ))}
                </select>
                <dl className="nudge-counts">
                  {(["sent7d", "sent30d", "dryRun7d", "failed7d"] as const).map((k) => (
                    <div key={k} className={k === "failed7d" && s.counts[k] > 0 ? "nudge-count--bad" : undefined}>
                      <dt>{l[k]}</dt>
                      <dd>{s.counts[k]}</dd>
                    </div>
                  ))}
                </dl>
              </div>

              {confirming === s.id && (
                <div className="nudge-confirm">
                  <span>{l.confirmLive}</span>
                  <button type="button" className="nudge-btn nudge-btn--primary" onClick={() => setMode(s.id, "live")}>
                    {l.confirm}
                  </button>
                  <button type="button" className="nudge-btn" onClick={() => setConfirming(null)}>
                    {l.cancel}
                  </button>
                </div>
              )}
              {rowError?.id === s.id && (
                <p className="nudge-note nudge-note--error" role="alert">
                  {rowError.message}
                </p>
              )}

              <div className="nudge-steps">
                {s.steps.map((st) => {
                  const isOpen = open?.sequence === s.id && open.step === st.id;
                  return (
                    <button
                      key={st.id}
                      type="button"
                      className="nudge-step"
                      aria-expanded={isOpen}
                      onClick={() => setOpen(isOpen ? null : { sequence: s.id, step: st.id })}
                    >
                      +{st.after} · {st.category}
                    </button>
                  );
                })}
              </div>
              {open?.sequence === s.id && <PreviewFrame client={client} l={l} sequence={s.id} step={open.step} />}
            </li>
          ))}
        </ul>
      )}
    </Loaded>
  );
}
