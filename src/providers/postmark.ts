import type { NudgeOptions } from "../types";
import { postJson } from "./http";

/** Sends through the Postmark API (https://postmarkapp.com/developer/api/email-api). */
export function postmark(opts: {
  serverToken: string;
  messageStream?: string;
  fetch?: typeof fetch;
}): NudgeOptions["send"] {
  const f = opts.fetch ?? fetch;
  return async (email, { signal }) => {
    const json = await postJson(
      f,
      "https://api.postmarkapp.com/email",
      { "x-postmark-server-token": opts.serverToken, accept: "application/json" },
      {
        From: email.from,
        To: email.to,
        Subject: email.subject,
        HtmlBody: email.html,
        TextBody: email.text,
        ReplyTo: email.replyTo,
        Headers: Object.entries(email.headers).map(([Name, Value]) => ({ Name, Value })),
        MessageStream: opts.messageStream,
        Metadata: email.tags,
      },
      signal,
      (j) => j?.Message,
    );
    // Postmark can answer 200 with a non-zero ErrorCode.
    if (json?.ErrorCode) throw new Error(json.Message ?? `Postmark error ${json.ErrorCode}`);
    return { id: json?.MessageID };
  };
}
