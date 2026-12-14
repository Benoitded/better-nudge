# src/providers

The senders of `better-nudge/providers` and the Resend bounce webhook. A sender is a plain `NudgeOptions["send"]`: `(email: OutgoingEmail, { signal }) => Promise<{ id?: string } | void>`. Read the root `AGENTS.md` first.

## Adding a provider

1. **No dependency.** Use `fetch` (take an optional `fetch` option, as `resend` does, so tests can pass a fake), or the object the caller hands over (`cloudflare({ binding })`, `smtp(transport)`). Never add a package to `dependencies`.
2. **HTTP APIs go through `postJson`** (`http.ts`). It posts JSON, parses the answer, and throws the provider's own message from `messageOf` on a non-2xx. The answer is `ProviderJson`: read it field by field with optional chaining (`j?.message`), never trust its shape.
3. **The idempotency key.** `email.idempotencyKey` is the engine's send key. Pass it as the provider's idempotency header when there is one (Resend: `idempotency-key`) and call `postJson(..., true)`. Without one, leave `idempotent` false, and where the API takes custom headers send the key as `X-Nudge-Key` (as `cloudflare` and `smtp` do) so a duplicate can be traced.
4. **Say when the email may have left.** The engine retries a send that throws, unless the error has `retryable: false` (`notRetryable(err)`). The rule:

   | What happened                                                                            | Throw                                                                     |
   | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
   | 4xx: the provider refused                                                                | the error as is (retryable: the next run tries again, 3 attempts at most) |
   | 5xx, network error, unreadable body, without an idempotency key                          | `notRetryable(err)`: the email may have left                              |
   | the same with an idempotency key                                                         | the error as is: the provider dedupes the retry                           |
   | an error from a binding or transport that does not say whether it sent                   | `notRetryable(err)`                                                       |
   | a 2xx whose body is not JSON                                                             | nothing: the email was accepted, return `{ id: undefined }`               |
   | a 2xx with an error flag in the body (Postmark `ErrorCode`, Cloudflare `success: false`) | a plain `Error` with the provider's message                               |

   `smtp` only retries an SMTP reply (an error with a numeric `responseCode`); the Cloudflare binding never retries.
5. **Pass `signal`** to `fetch`. The engine aborts it at `sendTimeoutMs` and never retries a timeout.
6. **Map every field** the others map: `from`, `to`, `subject`, `html`, `text`, `replyTo` (some APIs want it as a field, not a header), `headers` (they carry `List-Unsubscribe` and `List-Unsubscribe-Post` for marketing steps), `tags` when the API has them.
7. **Return the provider's message id** as `{ id }`: it lands in `nudgeSend.providerId`.
8. Export it from `index.ts`, document it in `docs/providers.md` (and its twin in `examples/readme/providers.ts`), and add it to `CHANGELOG.md`.

## The Resend webhook

`resendWebhook(auth, { secret })` checks the Svix signature (constant-time, timestamp within 5 minutes) and calls `auth.api.nudgeSuppress`. Only a complaint or a bounce of type `Permanent` suppresses the address. A transient bounce (a full mailbox) does nothing: the next send may succeed. A missing or odd `to` suppresses nothing and never throws. Another provider's bounces go through the project's own route calling `nudgeSuppress`.

## Tests

`tests/providers.test.ts`, with the `fake(body, status)` fetch at the top. A new provider adds at least:

- the request it builds (URL, headers, the idempotency key, the mapped fields) and the id it returns;
- a 4xx stays retryable, a 5xx and a network error follow the table above;
- a 2xx whose body is not JSON does not throw (a body that cannot be read at all follows the table above);
- the abort signal reaches `fetch` (the "each fetch provider passes the abort signal" test lists them).
