import type { NudgeOptions } from "../types";
import { postJson } from "./http";

/** Sends through the Resend API (https://resend.com/docs/api-reference/emails/send-email). */
export function resend(opts: { apiKey: string; fetch?: typeof fetch }): NudgeOptions["send"] {
  const f = opts.fetch ?? fetch;
  return async (email, { signal }) => {
    const json = await postJson(
      f,
      "https://api.resend.com/emails",
      { authorization: `Bearer ${opts.apiKey}`, "idempotency-key": email.idempotencyKey },
      {
        from: email.from,
        to: email.to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        reply_to: email.replyTo,
        headers: email.headers,
        tags: email.tags && Object.entries(email.tags).map(([name, value]) => ({ name, value })),
      },
      signal,
      (j) => j?.message,
      true,
    );
    return { id: json?.id };
  };
}
