/** POSTs JSON and returns the parsed body, throwing the provider's own message on a non-2xx answer. */
export async function postJson(
  f: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: unknown,
  signal: AbortSignal,
  messageOf: (json: any) => string | undefined,
): Promise<any> {
  const res = await f(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  if (!res.ok) throw new Error(messageOf(json) ?? `HTTP ${res.status}: ${text.slice(0, 200)}`);
  return json;
}
