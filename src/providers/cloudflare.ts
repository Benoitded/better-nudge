import type { NudgeOptions } from "../types";
import { notRetryable, postJson } from "./http";

// Cloudflare has no idempotency key: it travels in a custom header. Reply-To must use the field, not a header.
const message = (email: Parameters<NudgeOptions["send"]>[0]) => ({
  from: email.from,
  to: email.to,
  subject: email.subject,
  html: email.html,
  text: email.text,
  headers: { ...email.headers, "X-Nudge-Key": email.idempotencyKey },
});

/** Sends through a Cloudflare Email Service Workers binding (`env.EMAIL`). */
export function cloudflare(opts: {
  binding: { send(msg: unknown): Promise<{ messageId: string }> };
}): NudgeOptions["send"] {
  return async (email) => {
    // The binding's errors do not say whether the email left: never retried.
    const res = await opts.binding.send({ ...message(email), replyTo: email.replyTo }).catch((err) => {
      throw notRetryable(err);
    });
    return { id: res?.messageId };
  };
}

/** Sends through the Cloudflare Email Service REST API. */
export function cloudflareApi(opts: {
  accountId: string;
  apiToken: string;
  fetch?: typeof fetch;
}): NudgeOptions["send"] {
  const f = opts.fetch ?? fetch;
  return async (email, { signal }) => {
    const json = await postJson(
      f,
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(opts.accountId)}/email/sending/send`,
      { authorization: `Bearer ${opts.apiToken}` },
      { ...message(email), reply_to: email.replyTo },
      signal,
      (j) => j?.errors?.[0]?.message,
    );
    if (json?.success === false) throw new Error(json?.errors?.[0]?.message ?? "Cloudflare refused the email");
    return { id: json?.result?.message_id };
  };
}
