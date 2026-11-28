import type { NudgeOptions } from "../types";
import { notRetryable } from "./http";

/**
 * Sends through any nodemailer-like transport. SMTP has no abort: the send timeout still applies in the engine.
 * Only an SMTP reply (an error with a `responseCode`) is a clear refusal; any other error (a lost connection) may
 * hide an email that left, so it is not retried.
 */
export function smtp(transport: {
  sendMail(msg: Record<string, unknown>): Promise<{ messageId?: string }>;
}): NudgeOptions["send"] {
  return async (email) => {
    const res = await transport
      .sendMail({
        from: email.from,
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        replyTo: email.replyTo,
        headers: { ...email.headers, "X-Nudge-Key": email.idempotencyKey },
      })
      .catch((err) => {
        throw typeof err?.responseCode === "number" ? err : notRetryable(err);
      });
    return { id: res?.messageId };
  };
}
