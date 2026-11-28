import type { NudgeOptions } from "../types";

/** Sends through any nodemailer-like transport. SMTP has no abort: the send timeout still applies in the engine. */
export function smtp(transport: {
  sendMail(msg: Record<string, unknown>): Promise<{ messageId?: string }>;
}): NudgeOptions["send"] {
  return async (email) => {
    const res = await transport.sendMail({
      from: email.from,
      to: email.to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      replyTo: email.replyTo,
      headers: { ...email.headers, "X-Nudge-Key": email.idempotencyKey },
    });
    return { id: res?.messageId };
  };
}
