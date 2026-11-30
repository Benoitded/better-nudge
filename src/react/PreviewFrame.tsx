import { type CSSProperties, useState } from "react";
import { useNudgeEmailPreview } from "./hooks";
import type { Labels } from "./labels";
import { errorMessage, Loaded, type NudgeAdminClient, useCx } from "./shared";

// The frame grows with the email up to this height, then scrolls inside.
const FRAME_MIN = 120;
const FRAME_MAX = 800;

/**
 * Measures the email in its frame: the frame is set to 0px for the read, so the document's scrollHeight is its content
 * (it never reports less than the viewport, quirks mode included), then put back before the browser paints.
 * @param frame - The loaded iframe (same origin, no scripts).
 * @returns The height to give it, within FRAME_MIN and FRAME_MAX, or undefined when it cannot be read.
 */
export function contentHeight(frame: HTMLIFrameElement): number | undefined {
  const doc = frame.contentDocument;
  if (!doc?.documentElement || frame.hidden) return undefined;
  const previous = frame.style.height;
  frame.style.height = "0px";
  const height = doc.documentElement.scrollHeight;
  frame.style.height = previous;
  return Math.min(Math.max(height, FRAME_MIN), FRAME_MAX);
}

interface PreviewFrameProps {
  client: NudgeAdminClient;
  l: Labels;
  sequence: string;
  step: string;
}

/**
 * Renders one step for the signed-in admin in a script-free iframe sized to the email, with its plain text (in a box
 * of the same height, so the toggle never moves the page) and a test send.
 * @param client - The admin client.
 * @param l - The labels.
 * @param sequence - The sequence id.
 * @param step - The step id.
 * @returns The preview.
 */
export function PreviewFrame({ client, l, sequence, step }: PreviewFrameProps) {
  const preview = useNudgeEmailPreview(client, { sequence, step });
  const cx = useCx();
  const [showText, setShowText] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [height, setHeight] = useState<number>();

  const sendTest = async () => {
    setSending(true);
    setTest(null);
    try {
      await preview.sendTest();
      setTest({ ok: true, message: l.testSent });
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    } finally {
      setSending(false);
    }
  };

  return (
    <section className={cx("nudge-preview")} aria-label={l.emailPreview}>
      <Loaded query={preview} l={l} isEmpty={() => false}>
        {(email) => {
          const asText = showText || !email.html;
          const sized: CSSProperties | undefined = height ? { height, maxHeight: "none" } : undefined;
          return (
            <>
              <div className={cx("nudge-preview-bar")}>
                <p className={cx("nudge-subject")}>{email.subject}</p>
                {email.html && email.text && (
                  <button
                    type="button"
                    className={cx("nudge-btn nudge-btn--quiet")}
                    aria-pressed={showText}
                    onClick={() => setShowText((v) => !v)}
                  >
                    {l.plainText}
                  </button>
                )}
              </div>
              {/* A neutral well around the email: it is written for a white page, whatever the admin's theme. */}
              <div className={cx("nudge-preview-body")}>
                {asText && (
                  <pre className={cx("nudge-text")} style={email.html ? sized : undefined}>
                    {email.text || l.noBody}
                  </pre>
                )}
                {/* Kept mounted under the plain text, so going back neither reloads nor re-measures it. Same origin so
                    its height can be read; still no scripts, forms or navigation. */}
                {email.html && (
                  <iframe
                    className={cx("nudge-frame")}
                    sandbox="allow-same-origin"
                    srcDoc={email.html}
                    title={l.emailPreview}
                    hidden={asText}
                    style={sized}
                    onLoad={(e) => {
                      const h = contentHeight(e.currentTarget);
                      if (h) setHeight(h);
                    }}
                  />
                )}
              </div>
              <div className={cx("nudge-preview-bar")}>
                <button type="button" className={cx("nudge-btn")} disabled={sending} onClick={sendTest}>
                  {l.sendTest}
                </button>
                {test && (
                  <span className={cx(test.ok ? "nudge-muted" : "nudge-bad")} role="status">
                    {test.message}
                  </span>
                )}
              </div>
            </>
          );
        }}
      </Loaded>
    </section>
  );
}
