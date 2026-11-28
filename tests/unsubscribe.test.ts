import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { on, sequence, step } from "../src/define";
import { createStore } from "../src/store";
import type { NudgeOptions } from "../src/types";
import { signUnsubscribe, unsubscribeUrl, verifyUnsubscribe } from "../src/unsubscribe";
import { makePgAuth } from "./helpers/pgAuth";

const secret = "unsub-secret";
const options: NudgeOptions = {
  secret,
  from: "test@example.com",
  send: async () => {},
  sequences: [
    sequence("a", { start: on("signup"), steps: [step("1d", { template: () => ({ subject: "s", text: "t" }) })] }),
  ],
};
const form = { "content-type": "application/x-www-form-urlencoded" };

describe("unsubscribe tokens", () => {
  it("round-trips, and a tampered payload or signature gives null", async () => {
    const token = await signUnsubscribe(secret, "u.1", "a.b");
    expect(await verifyUnsubscribe(secret, token)).toEqual({ userId: "u.1", scope: "a.b" });
    const [payload, sig] = token.split(".");
    const other = (await signUnsubscribe(secret, "u2", "a.b")).split(".")[0];
    expect(await verifyUnsubscribe(secret, `${other}.${sig}`)).toBeNull();
    expect(await verifyUnsubscribe(secret, `${payload}.${sig.slice(0, -2)}AA`)).toBeNull();
    expect(await verifyUnsubscribe("other-secret", token)).toBeNull();
    for (const junk of ["", "x", "a.b.c", "!!!.???", `${payload}.`])
      expect(await verifyUnsubscribe(secret, junk)).toBeNull();
  });

  it("builds the URL from the app url and base path", () => {
    expect(unsubscribeUrl("https://app.test", "/api/auth", "tok")).toBe(
      "https://app.test/api/auth/nudge/unsubscribe?t=tok",
    );
  });
});

describe("unsubscribe endpoints", () => {
  let ctx: Awaited<ReturnType<typeof makePgAuth>>;
  const store = () => createStore(ctx.adapter);
  const url = (t: string) => `http://localhost:3000/api/auth/nudge/unsubscribe?t=${encodeURIComponent(t)}`;
  // Better Auth skips its origin check under test unless told otherwise; turn it on to prove the bypass is real.
  beforeAll(async () => {
    ctx = await makePgAuth(options, { advanced: { disableOriginCheck: false } });
  });
  afterAll(() => ctx.close());
  const mkUser = async (name: string) =>
    (
      await ctx.adapter.create<{ id: string }>({
        model: "user",
        data: { name, email: `${name}@t.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      })
    ).id;

  it("POST List-Unsubscribe=One-Click with no Origin and no cookie unsubscribes the token's scope", async () => {
    const u1 = await mkUser("u1");
    const token = await signUnsubscribe(secret, u1, "a");
    const res = await ctx.auth.handler(
      new Request(url(token), { method: "POST", headers: form, body: "List-Unsubscribe=One-Click" }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("You are unsubscribed");
    expect(await store().isUnsubscribed(u1, "a")).toBe(true);
    expect(await store().isUnsubscribed(u1, "b")).toBe(false);
  });

  it("POST scope=all blocks every sequence", async () => {
    const u2 = await mkUser("u2");
    const token = await signUnsubscribe(secret, u2, "a");
    const res = await ctx.auth.handler(new Request(url(token), { method: "POST", headers: form, body: "scope=all" }));
    expect(res.status).toBe(200);
    expect(await store().isUnsubscribed(u2, "a")).toBe(true);
    expect(await store().isUnsubscribed(u2, "zzz")).toBe(true);
  });

  it("a token for a deleted user still answers 200", async () => {
    const token = await signUnsubscribe(secret, "gone", "a");
    const res = await ctx.auth.handler(
      new Request(url(token), { method: "POST", headers: form, body: "List-Unsubscribe=One-Click" }),
    );
    expect(res.status).toBe(200);
  });

  it("accepts multipart/form-data bodies (RFC 8058), one-click and scope=all", async () => {
    const u5 = await mkUser("u5");
    const token = await signUnsubscribe(secret, u5, "a");
    const one = new FormData();
    one.set("List-Unsubscribe", "One-Click");
    expect((await ctx.auth.handler(new Request(url(token), { method: "POST", body: one }))).status).toBe(200);
    expect(await store().isUnsubscribed(u5, "a")).toBe(true);
    expect(await store().isUnsubscribed(u5, "b")).toBe(false);
    const u6 = await mkUser("u6");
    const all = new FormData();
    all.set("scope", "all");
    const res = await ctx.auth.handler(
      new Request(url(await signUnsubscribe(secret, u6, "a")), { method: "POST", body: all }),
    );
    expect(res.status).toBe(200);
    expect(await store().isUnsubscribed(u6, "zzz")).toBe(true);
  });

  it("GET renders a form posting to the same URL", async () => {
    const token = await signUnsubscribe(secret, "u3", "a");
    const res = await ctx.auth.handler(new Request(url(token)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('lang="en"');
    expect(html).toContain('method="POST"');
    expect(html).toContain(`action="${url(token).replace("http://localhost:3000", "")}"`);
    expect(html).toContain('name="scope" value="all"');
  });

  it("an invalid or missing token answers 400 with HTML", async () => {
    for (const req of [
      new Request(url("nope"), { method: "POST", headers: form, body: "List-Unsubscribe=One-Click" }),
      new Request("http://localhost:3000/api/auth/nudge/unsubscribe", { method: "POST", headers: form, body: "" }),
      new Request(url("nope")),
    ]) {
      const res = await ctx.auth.handler(req);
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("text/html");
    }
    expect(await store().isUnsubscribed("nope", "a")).toBe(false);
  });

  it("GET redirects to unsubscribe.redirectTo when set", async () => {
    const own = await makePgAuth({ ...options, unsubscribe: { redirectTo: "https://app.test/bye" } });
    try {
      const token = await signUnsubscribe(secret, "u4", "a");
      const res = await own.auth.handler(new Request(url(token)));
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`https://app.test/bye?t=${encodeURIComponent(token)}`);
    } finally {
      await own.close();
    }
  });
});
