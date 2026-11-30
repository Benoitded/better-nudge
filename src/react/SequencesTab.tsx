import { useState } from "react";
import type { Mode } from "../types";
import { useNudgeSequences } from "./hooks";
import { PreviewFrame } from "./PreviewFrame";
import { delayLabel, errorMessage, Loaded, type TabProps, useCx } from "./shared";

const MODES: Mode[] = ["off", "dry_run", "live"];
const COUNTS = ["sent7d", "sent30d", "dryRun7d", "failed7d"] as const;

/**
 * One row per sequence: its name and description, its mode (going live asks first), its steps in order and its
 * counts, aligned under one header. A step opens its preview.
 * @param client - The admin client.
 * @param l - The labels.
 * @returns The sequences tab.
 */
export function SequencesTab({ client, l }: TabProps) {
  const seqs = useNudgeSequences(client);
  const cx = useCx();
  const [confirming, setConfirming] = useState<string | null>(null);
  const [rowError, setRowError] = useState<{ id: string; message: string } | null>(null);
  const [open, setOpen] = useState<{ sequence: string; step: string } | null>(null);
  const modeLabel: Record<Mode, string> = { off: l.modeOff, dry_run: l.modeDryRun, live: l.modeLive };

  const setMode = async (sequence: string, mode: Mode) => {
    setConfirming(null);
    setRowError(null);
    try {
      await seqs.setMode(sequence, mode);
    } catch (err) {
      setRowError({ id: sequence, message: errorMessage(err) });
    }
  };

  return (
    <Loaded query={seqs} l={l} isEmpty={(d) => d.sequences.length === 0}>
      {({ sequences }) => (
        <div className={cx("nudge-seqs")}>
          {/* The column titles, once; each row repeats them for screen readers and narrow screens. */}
          <div className={cx("nudge-seq nudge-seq--head")} aria-hidden="true">
            <span>{l.sequence}</span>
            {/* The mode column has no title: the control says what it is, and its width differs from the title's. */}
            <span />
            <span className={cx("nudge-seq-counts")}>
              {COUNTS.map((k) => (
                <span key={k}>{l[k]}</span>
              ))}
            </span>
          </div>
          <ul className={cx("nudge-list")}>
            {sequences.map((s) => {
              const label = s.label ?? s.id;
              return (
                <li key={s.id} className={cx("nudge-seq")}>
                  <div className={cx("nudge-seq-title")}>
                    <span className={cx("nudge-seq-name")}>{label}</span>
                    {label !== s.id && <code className={cx("nudge-id")}>{s.id}</code>}
                    {s.description && <p className={cx("nudge-seq-desc")}>{s.description}</p>}
                  </div>

                  {/* Buttons, not radios: arrow keys on a radio group would switch a sequence on the way past. */}
                  <fieldset
                    className={cx("nudge-seg")}
                    aria-label={`${l.mode}: ${s.id}`}
                    title={s.source === "admin" ? l.setByAdmin : undefined}
                  >
                    {MODES.map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={cx(`nudge-seg-item nudge-seg-item--${m}`)}
                        aria-pressed={s.mode === m}
                        onClick={() => {
                          if (s.mode === m) return;
                          if (m === "live") setConfirming(s.id);
                          else void setMode(s.id, m);
                        }}
                      >
                        <span>{modeLabel[m]}</span>
                      </button>
                    ))}
                  </fieldset>

                  <dl className={cx("nudge-seq-counts")}>
                    {COUNTS.map((k) => {
                      const n = s.counts[k];
                      const tone = n === 0 ? "nudge-zero" : k === "failed7d" ? "nudge-bad" : undefined;
                      return (
                        <div key={k} className={cx(tone)}>
                          <dt>{l[k]}</dt>
                          <dd>{n}</dd>
                        </div>
                      );
                    })}
                  </dl>

                  {(confirming === s.id || rowError?.id === s.id) && (
                    <div className={cx("nudge-seq-wide")}>
                      {confirming === s.id && (
                        <div className={cx("nudge-confirm")}>
                          <span>{l.confirmLive}</span>
                          <button
                            type="button"
                            className={cx("nudge-btn nudge-btn--primary")}
                            onClick={() => setMode(s.id, "live")}
                          >
                            {l.confirm}
                          </button>
                          <button type="button" className={cx("nudge-btn")} onClick={() => setConfirming(null)}>
                            {l.cancel}
                          </button>
                        </div>
                      )}
                      {rowError?.id === s.id && (
                        <p className={cx("nudge-note nudge-note--error")} role="alert">
                          {rowError.message}
                        </p>
                      )}
                    </div>
                  )}

                  <ol className={cx("nudge-steps")}>
                    {s.steps.map((st) => {
                      const isOpen = open?.sequence === s.id && open.step === st.id;
                      return (
                        <li key={st.id}>
                          <button
                            type="button"
                            className={cx("nudge-step")}
                            aria-expanded={isOpen}
                            onClick={() => setOpen(isOpen ? null : { sequence: s.id, step: st.id })}
                          >
                            <span className={cx("nudge-step-when")}>{delayLabel(st.after, l.day)}</span>
                            <code className={cx("nudge-id")}>{st.id}</code>
                            {st.category === "transactional" && (
                              <span className={cx("nudge-muted")}>{l.transactional}</span>
                            )}
                            <svg
                              className={cx("nudge-chevron")}
                              viewBox="0 0 16 16"
                              width="14"
                              height="14"
                              fill="none"
                              stroke="currentColor"
                              aria-hidden="true"
                            >
                              <path d="M4 6l4 4 4-4" />
                            </svg>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                  {open?.sequence === s.id && (
                    <div className={cx("nudge-seq-wide")}>
                      <PreviewFrame client={client} l={l} sequence={s.id} step={open.step} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Loaded>
  );
}
