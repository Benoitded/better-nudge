/**
 * Marks an error the email may have survived (it may have left): the engine then never retries it.
 * @param err - The error.
 * @returns The same error, with `retryable: false`.
 */
export function notRetryable(err: unknown): unknown {
  if (err !== null && typeof err === "object") Object.assign(err, { retryable: false });
  return err;
}

/** A provider's JSON answer, read field by field with optional chaining. */
// biome-ignore lint/suspicious/noExplicitAny: untyped by nature, every read is guarded
export type ProviderJson = any;

/**
 * POSTs JSON and returns the parsed body, throwing the provider's own message on a non-2xx answer.
 * Without an idempotency key (`idempotent` false), a network error or a 5xx may hide an email that left, so it is
 * thrown with `retryable: false`; a 4xx is a refusal and stays retryable.
 * @param idempotent - True when the provider dedupes on the idempotency key, so a retry cannot send twice (default false, optional).
 */
export async function postJson(
  f: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  messageOf: (json: ProviderJson) => string | undefined,
  idempotent = false,
): Promise<ProviderJson> {
  const unsure = (err: unknown) => (idempotent ? err : notRetryable(err));
  let res: Response;
  try {
    res = await f(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    throw unsure(err);
  }
  // Past this point the status has arrived: an unreadable body must not make a 2xx (accepted) retryable.
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw unsure(err);
  }
  let json: ProviderJson;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const err = new Error(messageOf(json) ?? `HTTP ${res.status}: ${text.slice(0, 200)}`);
    throw res.status >= 500 ? unsure(err) : err;
  }
  return json;
}
