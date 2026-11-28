import { betterAuth } from "better-auth";
import { type NudgeOptions, nudge } from "better-nudge";
import { cloudflare, cloudflareApi, postmark, resend, resendWebhook, smtp } from "better-nudge/providers";
import { createTransport } from "nodemailer";

declare const env: { EMAIL: { send(msg: unknown): Promise<{ messageId: string }> } };

// Pick one as `send`:
export const senders: Array<NudgeOptions["send"]> = [
  resend({ apiKey: process.env.RESEND_API_KEY! }),
  postmark({ serverToken: process.env.POSTMARK_TOKEN!, messageStream: "broadcast" }),
  cloudflare({ binding: env.EMAIL }), // Workers binding
  cloudflareApi({ accountId: process.env.CF_ACCOUNT_ID!, apiToken: process.env.CF_API_TOKEN! }), // REST
  smtp(createTransport({ host: "smtp.example.com", port: 587, auth: { user: "u", pass: "p" } })), // Nodemailer
  // Any other provider: your own function.
  async ({ idempotencyKey, ...email }, { signal }) => {
    const res = await fetch("https://mail.example.com/send", {
      method: "POST",
      body: JSON.stringify(email),
      headers: { "idempotency-key": idempotencyKey },
      signal,
    });
    if (!res.ok) throw new Error(`refused: ${res.status}`); // throw only when the email definitely did not leave
    return { id: res.headers.get("x-message-id") ?? undefined };
  },
];

const auth = betterAuth({
  plugins: [nudge({ secret: "x".repeat(32), from: "Acme <hello@acme.com>", send: senders[0], sequences: [] })],
});

// app/api/webhooks/resend/route.ts: bounces and complaints suppress the address
export const POST = resendWebhook(auth, { secret: process.env.RESEND_WEBHOOK_SECRET! }); // "whsec_..."
