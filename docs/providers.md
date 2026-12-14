# Providers

`send` is a function `(email, { signal }) => Promise<{ id? } | void>`. The built-in ones live in `better-nudge/providers` and use only `fetch` (or the object you pass), so they run on edge runtimes and add no dependency ([`examples/readme/providers.ts`](https://github.com/Benoitded/better-nudge/blob/main/examples/readme/providers.ts)).

```ts
import { cloudflare, cloudflareApi, postmark, resend, smtp } from "better-nudge/providers";

resend({ apiKey });
postmark({ serverToken, messageStream: "broadcast" });
cloudflare({ binding: env.EMAIL }); // Workers send_email binding
cloudflareApi({ accountId, apiToken }); // REST, from anywhere
smtp(nodemailerTransport); // anything with sendMail(), Nodemailer-shaped
```

| Provider | Idempotency | Notes |
|---|---|---|
| `resend` | `Idempotency-Key` header | every error is retried: Resend dedupes on the key, but only for 24 hours. Retries come at the next runs, minutes apart; if your runs stop for a day after a network error, a later retry may send again |
| `postmark` | none | a 4xx is retried, a 5xx or a network error is not (the email may have left); `messageStream` is optional |
| `cloudflare`, `cloudflareApi` | none: sent as an `X-Nudge-Key` header | `cloudflareApi` retries a 4xx only, the binding never retries. Cloudflare rejects a `List-Unsubscribe` that is not https, so a local `http://` `appUrl` fails; use a tunnel |
| `smtp` | none: sent as `X-Nudge-Key` | only an SMTP reply (an error with a `responseCode`) is retried. Cannot abort: the send timeout still applies in the engine, the email may still leave |

## Your own function

It receives `{ from, to, subject, html, text, replyTo, tags, headers, idempotencyKey }` and `{ signal }`. Pass `idempotencyKey` to your provider if it supports one. A thrown error is retried (up to 3 attempts), so when the email may have left (a network error, a 5xx, with no idempotency key behind it) throw an error with `retryable: false` (see [Safety](operations.md#safety)):

```ts
send: async ({ idempotencyKey, ...email }, { signal }) => {
  const res = await fetch("https://mail.example.com/send", {
    method: "POST",
    body: JSON.stringify(email),
    headers: { "idempotency-key": idempotencyKey },
    signal,
  });
  // A 4xx is a refusal: retried. A 5xx may hide an email that left: with an idempotency key the provider dedupes the
  // retry; without one, throw Object.assign(new Error(...), { retryable: false }) instead.
  if (!res.ok) throw new Error(`refused: ${res.status}`);
  return { id: res.headers.get("x-message-id") ?? undefined };
},
```

## Bounces and complaints (Resend)

`resendWebhook` is a request handler that checks Resend's Svix signature and suppresses the address on a permanent bounce or a complaint. Soft bounces (a full mailbox, a temporary refusal) are ignored. Mount it on any route and register its URL and secret in Resend.

```ts
// app/api/webhooks/resend/route.ts
import { resendWebhook } from "better-nudge/providers";

export const POST = resendWebhook(auth, { secret: process.env.RESEND_WEBHOOK_SECRET! }); // "whsec_..."
```

For another provider, call `auth.api.nudgeSuppress({ body: { email, reason } })` from your own webhook.
