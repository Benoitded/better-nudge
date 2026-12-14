import { describe, expect, it, vi } from "vitest";
import { cloudflare, cloudflareApi, postmark, resend, resendWebhook, smtp } from "../src/providers";
import type { OutgoingEmail } from "../src/types";

const email: OutgoingEmail = {
  from: "a@b.co",
  to: "u@b.co",
  subject: "Hi",
  html: "<p>x</p>",
  text: "x",
  replyTo: "r@b.co",
  tags: { sequence: "welcome" },
  headers: { "List-Unsubscribe": "<https://x.co/u>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
  idempotencyKey: "k1",
};
const signal = new AbortController().signal;

function fake(body: unknown, status = 200) {
  // biome-ignore lint/suspicious/noExplicitAny: the tests read the posted JSON freely
  const calls: { url: string; headers: Headers; body: any; signal?: AbortSignal | null }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: new Headers(init.headers), body: JSON.parse(init.body as string), signal: init.signal });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("senders", () => {
  it("resend maps the email and the idempotency key", async () => {
    const { f, calls } = fake({ id: "abc" });
    const out = await resend({ apiKey: "re_x", fetch: f })(email, { signal });
    const req = calls[0];
    expect(req.url).toBe("https://api.resend.com/emails");
    expect(req.headers.get("authorization")).toBe("Bearer re_x");
    expect(req.headers.get("idempotency-key")).toBe("k1");
    expect(req.body).toMatchObject({
      reply_to: "r@b.co",
      headers: { "List-Unsubscribe": expect.any(String) },
      tags: [{ name: "sequence", value: "welcome" }],
    });
    expect(out).toEqual({ id: "abc" });
  });

  it("a provider error throws with the provider message", async () => {
    const { f } = fake({ name: "validation_error", message: "bad from", statusCode: 422 }, 422);
    await expect(resend({ apiKey: "x", fetch: f })(email, { signal })).rejects.toThrow("bad from");
    const pm = fake({ ErrorCode: 300, Message: "invalid email" }, 422);
    await expect(postmark({ serverToken: "t", fetch: pm.f })(email, { signal })).rejects.toThrow("invalid email");
  });

  it("cloudflare binding gets the key as X-Nudge-Key", async () => {
    const binding = { send: vi.fn(async () => ({ messageId: "m1" })) };
    const out = await cloudflare({ binding })(email, { signal });
    expect(binding.send).toHaveBeenCalledWith(
      expect.objectContaining({
        replyTo: "r@b.co",
        headers: expect.objectContaining({ "X-Nudge-Key": "k1", "List-Unsubscribe": expect.any(String) }),
      }),
    );
    expect(out).toEqual({ id: "m1" });
  });

  it("cloudflareApi reads result.message_id and throws on success false", async () => {
    const ok = fake({ success: true, errors: [], result: { message_id: "m2" } });
    expect(await cloudflareApi({ accountId: "acc", apiToken: "t", fetch: ok.f })(email, { signal })).toEqual({
      id: "m2",
    });
    expect(ok.calls[0].url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/email/sending/send");
    expect(ok.calls[0].body).toMatchObject({ reply_to: "r@b.co", headers: { "X-Nudge-Key": "k1" } });
    const bad = fake({ success: false, errors: [{ code: 1, message: "domain not verified" }] });
    await expect(cloudflareApi({ accountId: "acc", apiToken: "t", fetch: bad.f })(email, { signal })).rejects.toThrow(
      "domain not verified",
    );
  });

  it("postmark maps headers to Name/Value pairs", async () => {
    const { f, calls } = fake({ ErrorCode: 0, MessageID: "p1" });
    const out = await postmark({ serverToken: "tok", messageStream: "broadcast", fetch: f })(email, { signal });
    expect(calls[0].headers.get("x-postmark-server-token")).toBe("tok");
    expect(calls[0].body).toMatchObject({
      HtmlBody: "<p>x</p>",
      ReplyTo: "r@b.co",
      MessageStream: "broadcast",
      Metadata: { sequence: "welcome" },
      Headers: expect.arrayContaining([{ Name: "List-Unsubscribe", Value: "<https://x.co/u>" }]),
    });
    expect(out).toEqual({ id: "p1" });
  });

  it("smtp passes replyTo and headers to sendMail", async () => {
    const sendMail = vi.fn(async () => ({ messageId: "s1" }));
    expect(await smtp({ sendMail })(email, { signal })).toEqual({ id: "s1" });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        replyTo: "r@b.co",
        headers: expect.objectContaining({ "List-Unsubscribe": expect.any(String) }),
      }),
    );
  });

  it("an unreadable body after a 2xx or a 5xx is final for postmark and cloudflareApi, retryable for resend", async () => {
    const unreadable = (status: number) =>
      (async () => {
        const res = new Response("x", { status });
        res.text = () => Promise.reject(new Error("body lost"));
        return res;
      }) as unknown as typeof fetch;
    const failure = (p: Promise<unknown>) =>
      p.then(
        () => undefined,
        (err) => err as { retryable?: boolean },
      );
    for (const status of [200, 503]) {
      const f = unreadable(status);
      expect((await failure(postmark({ serverToken: "t", fetch: f })(email, { signal })))?.retryable).toBe(false);
      expect(
        (await failure(cloudflareApi({ accountId: "a", apiToken: "t", fetch: f })(email, { signal })))?.retryable,
      ).toBe(false);
      expect(
        (await failure(resend({ apiKey: "x", fetch: unreadable(status) })(email, { signal })))?.retryable,
      ).toBeUndefined();
    }
  });

  it("cloudflareApi never throws after a 2xx whose body is not JSON", async () => {
    const f = (async () => new Response("OK", { status: 200 })) as unknown as typeof fetch;
    expect(await cloudflareApi({ accountId: "a", apiToken: "t", fetch: f })(email, { signal })).toEqual({
      id: undefined,
    });
  });

  it("cloudflareApi accepts a 2xx without a success field", async () => {
    const { f } = fake({ result: { message_id: "m3" } });
    expect(await cloudflareApi({ accountId: "acc", apiToken: "t", fetch: f })(email, { signal })).toEqual({ id: "m3" });
  });

  it("without an idempotency key, a 5xx or a network error is not retryable; a 4xx is; resend always is", async () => {
    const failure = (send: Promise<unknown>) =>
      send.then(
        () => null,
        (err) => err as { retryable?: boolean },
      );
    const down = fake({ Message: "unavailable" }, 503);
    expect(await failure(postmark({ serverToken: "t", fetch: down.f })(email, { signal }))).toMatchObject({
      message: "unavailable",
      retryable: false,
    });
    const cf = fake({ success: false, errors: [{ message: "busy" }] }, 502);
    expect(
      (await failure(cloudflareApi({ accountId: "a", apiToken: "t", fetch: cf.f })(email, { signal })))?.retryable,
    ).toBe(false);
    const offline = (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect((await failure(postmark({ serverToken: "t", fetch: offline })(email, { signal })))?.retryable).toBe(false);
    const refused = fake({ Message: "invalid email" }, 422);
    expect(
      (await failure(postmark({ serverToken: "t", fetch: refused.f })(email, { signal })))?.retryable,
    ).toBeUndefined();
    const reDown = fake({ message: "unavailable" }, 503);
    expect((await failure(resend({ apiKey: "x", fetch: reDown.f })(email, { signal })))?.retryable).toBeUndefined();
    expect((await failure(resend({ apiKey: "x", fetch: offline })(email, { signal })))?.retryable).toBeUndefined();
  });

  it("smtp retries only an SMTP refusal; the cloudflare binding never retries", async () => {
    const failure = (send: Promise<unknown>) =>
      send.then(
        () => null,
        (err) => err as { retryable?: boolean },
      );
    const refused = Object.assign(new Error("550 mailbox unavailable"), { responseCode: 550 });
    const lost = new Error("Connection closed");
    expect(
      (await failure(smtp({ sendMail: async () => Promise.reject(refused) })(email, { signal })))?.retryable,
    ).toBeUndefined();
    expect((await failure(smtp({ sendMail: async () => Promise.reject(lost) })(email, { signal })))?.retryable).toBe(
      false,
    );
    const binding = { send: async () => Promise.reject(new Error("internal error")) };
    expect((await failure(cloudflare({ binding })(email, { signal })))?.retryable).toBe(false);
  });

  it("each fetch provider passes the abort signal to fetch", async () => {
    const ac = new AbortController();
    const r = fake({ id: "1" });
    const p = fake({ MessageID: "1" });
    const c = fake({ success: true, result: { message_id: "1" } });
    await resend({ apiKey: "x", fetch: r.f })(email, { signal: ac.signal });
    await postmark({ serverToken: "x", fetch: p.f })(email, { signal: ac.signal });
    await cloudflareApi({ accountId: "a", apiToken: "x", fetch: c.f })(email, { signal: ac.signal });
    for (const x of [r, p, c]) expect(x.calls[0].signal).toBe(ac.signal);
  });
});

describe("resendWebhook", () => {
  const raw = new Uint8Array(24).fill(7);
  const secret = `whsec_${btoa(String.fromCharCode(...raw))}`;
  async function signed(payload: unknown, opts: { ts?: number; id?: string } = {}) {
    const body = JSON.stringify(payload);
    const id = opts.id ?? "msg_1";
    const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
    const key = await crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${ts}.${body}`)));
    const headers = {
      "svix-id": id,
      "svix-timestamp": ts,
      "svix-signature": `v1,AAAA v1,${btoa(String.fromCharCode(...sig))}`,
    };
    return new Request("https://x.co/hook", { method: "POST", headers, body });
  }
  const bounce = (type: string) => ({
    type: "email.bounced",
    data: { to: ["a@b.co"], bounce: { type, subType: "General" } },
  });

  it("suppresses on a valid permanent bounce and refuses a bad signature", async () => {
    const suppress = vi.fn(async () => ({}));
    const handler = resendWebhook({ api: { nudgeSuppress: suppress } }, { secret });
    expect((await handler(await signed(bounce("Permanent")))).status).toBe(200);
    expect(suppress).toHaveBeenCalledWith({ body: { email: "a@b.co", reason: "bounce" } });

    const good = await signed(bounce("Permanent"));
    const tampered = new Request(good.url, {
      method: "POST",
      headers: good.headers,
      body: JSON.stringify(bounce("Permanent")).replace("a@b", "c@b"),
    });
    expect((await handler(tampered)).status).toBe(401);
    expect((await handler(await signed(bounce("Permanent"), { ts: Math.floor(Date.now() / 1000) - 600 }))).status).toBe(
      401,
    );
    expect((await handler(new Request("https://x.co/hook", { method: "POST", body: "{}" }))).status).toBe(401);
  });

  it("a transient bounce and an unrelated event do not suppress, a complaint does", async () => {
    const suppress = vi.fn(async () => ({}));
    const handler = resendWebhook({ api: { nudgeSuppress: suppress } }, { secret });
    expect((await handler(await signed(bounce("Temporary")))).status).toBe(200);
    expect((await handler(await signed({ type: "email.delivered", data: { to: ["a@b.co"] } }))).status).toBe(200);
    expect(suppress).not.toHaveBeenCalled();
    expect((await handler(await signed({ type: "email.complained", data: { to: ["a@b.co"] } }))).status).toBe(200);
    expect(suppress).toHaveBeenCalledWith({ body: { email: "a@b.co", reason: "complaint" } });
  });

  it("a string to is one address; a missing or odd to suppresses nothing and does not throw", async () => {
    const suppress = vi.fn(async () => ({}));
    const handler = resendWebhook({ api: { nudgeSuppress: suppress } }, { secret });
    const complaint = (to: unknown) => ({ type: "email.complained", data: { to } });
    expect((await handler(await signed(complaint("a@b.co")))).status).toBe(200);
    expect(suppress).toHaveBeenCalledTimes(1);
    expect(suppress).toHaveBeenCalledWith({ body: { email: "a@b.co", reason: "complaint" } });
    for (const to of [undefined, null, 42, "", [""], { email: "x@b.co" }, [7, null]])
      expect((await handler(await signed(complaint(to)))).status).toBe(200);
    expect(suppress).toHaveBeenCalledTimes(1);
  });
});
