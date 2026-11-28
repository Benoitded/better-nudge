import { useState } from "react";
import type { Labels } from "./labels";
import { errorMessage, Loaded, type NudgeAdminClient, unwrap, useLoad } from "./shared";

interface PreviewFrameProps {
  client: NudgeAdminClient;
  l: Labels;
  sequence: string;
  step: string;
}

/**
 * Renders one step for the signed-in admin in a script-free iframe, with its plain text and a test send.
 * @param client - The admin client.
 * @param l - The labels.
 * @param sequence - The sequence id.
 * @param step - The step id.
 * @returns The preview.
 */
export function PreviewFrame({ client, l, sequence, step }: PreviewFrameProps) {
  const [result] = useLoad(() => unwrap(client.nudge.admin.preview({ sequence, step })), [client, sequence, step]);
  const [showText, setShowText] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [sending, setSending] = useState(false);

  const sendTest = async () => {
    setSending(true);
    setTest(null);
    try {
      await unwrap(client.nudge.admin.testSend({ sequence, step }));
      setTest({ ok: true, message: l.testSent });
    } catch (err) {
      setTest({ ok: false, message: errorMessage(err) });
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="nudge-preview" aria-label={l.preview}>
      <Loaded result={result} l={l} isEmpty={() => false}>
        {(email) => {
          const asText = showText || !email.html;
          return (
            <>
              <div className="nudge-preview-bar">
                <p className="nudge-subject">{email.subject}</p>
                {email.html && email.text && (
                  <button
                    type="button"
                    className="nudge-btn"
                    aria-pressed={showText}
                    onClick={() => setShowText((v) => !v)}
                  >
                    {l.plainText}
                  </button>
                )}
              </div>
              {asText ? (
                <pre className="nudge-text">{email.text || l.noBody}</pre>
              ) : (
                <iframe className="nudge-frame" sandbox="" srcDoc={email.html} title={l.preview} />
              )}
              <div className="nudge-preview-bar">
                <button type="button" className="nudge-btn nudge-btn--primary" disabled={sending} onClick={sendTest}>
                  {l.sendTest}
                </button>
                {test && (
                  <span className={test.ok ? "nudge-ok" : "nudge-note--error"} role="status">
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
