import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { on, sequence, step } from "../src/define";
import { createStore } from "../src/store";
import type { NudgeOptions } from "../src/types";
import { signUnsubscribe, unsubscribeUrl, verifyUnsubscribe } from "../src/unsubscribe";
import { makeAuth } from "./helpers/makeAuth";

const secret = "unsub-secret-unsub-secret-unsub-secret";
const options: NudgeOptions = {
  secret,
  from: "test@example.com",
  send: async () => {},
  canReceive: () => true,
  sequences: [
    sequence("a", {
      start: on("signup"),
      steps: [step("1d", { id: "1d", template: () => ({ subject: "s", text: "t" }) })],
    }),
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
  let ctx: Awaited<ReturnType<typeof makeAuth>>;
  const store = () => createStore(ctx.adapter);
  const url = (t: string) => `http://localhost:3000/api/auth/nudge/unsubscribe?t=${encodeURIComponent(t)}`;
  // Better Auth skips its origin check under test unless told otherwise; turn it on to prove the bypass is real.
  beforeAll(async () => {
    ctx = await makeAuth(options, { advanced: { disableOriginCheck: false }, emailAndPassword: { enabled: true } });
  });
  afterAll(() => ctx.close());
  const mkUser = async (name: string) =>
    (
      await ctx.adapter.create<{ id: string }>({
        model: "user",
        data: { name, email: `${name}@t.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      })
    ).id;

  it("POST List-Unsubscribe=One-Click with no Origin and no cookie unsubscribes from all marketing", async () => {
    const u1 = await mkUser("u1");
    const token = await signUnsubscribe(secret, u1, "a");
    const res = await ctx.auth.handler(
      new Request(url(token), { method: "POST", headers: form, body: "List-Unsubscribe=One-Click" }),
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("You are unsubscribed");
    expect(await store().isUnsubscribed(u1, "a")).toBe(true);
    expect(await store().isUnsubscribed(u1, "b")).toBe(true);
    expect(await store().listUnsubscribes(u1)).toEqual([
      { scope: "all", reason: "one_click", createdAt: expect.any(Date) },
    ]);
  });

  it("the page's form without the checkbox unsubscribes from the token's sequence only", async () => {
    const u7 = await mkUser("u7");
    const token = await signUnsubscribe(secret, u7, "a");
    const res = await ctx.auth.handler(new Request(url(token), { method: "POST", headers: form, body: "" }));
    expect(res.status).toBe(200);
    expect(await store().isUnsubscribed(u7, "a")).toBe(true);
    expect(await store().isUnsubscribed(u7, "b")).toBe(false);
    expect(await store().listUnsubscribes(u7)).toEqual([{ scope: "a", reason: "user", createdAt: expect.any(Date) }]);
  });

  it("a browser form submit with a session cookie and a same-origin Origin succeeds", async () => {
    const { headers, response } = await ctx.auth.api.signUpEmail({
      body: { email: "browser@t.test", password: "password-1234", name: "B" },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const token = await signUnsubscribe(secret, response.user.id, "a");
    const submit = (origin: string) =>
      ctx.auth.handler(
        new Request(url(token), { method: "POST", headers: { ...form, cookie, origin }, body: "scope=all" }),
      );
    expect((await submit("https://evil.test")).status).toBe(403);
    expect(await store().isUnsubscribed(response.user.id, "zzz")).toBe(false);
    expect((await submit("http://localhost:3000")).status).toBe(200);
    expect(await store().isUnsubscribed(response.user.id, "zzz")).toBe(true);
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
    expect(await store().isUnsubscribed(u5, "b")).toBe(true);
    const u6 = await mkUser("u6");
    const all = new FormData();
    all.set("scope", "all");
    const res = await ctx.auth.handler(
      new Request(url(await signUnsubscribe(secret, u6, "a")), { method: "POST", body: all }),
    );
    expect(res.status).toBe(200);
    expect(await store().isUnsubscribed(u6, "zzz")).toBe(true);
  });

  it("GET renders a form posting to the same page, by a relative action", async () => {
    const token = await signUnsubscribe(secret, await mkUser("u3"), "a");
    const res = await ctx.auth.handler(new Request(url(token)));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('lang="en"');
    expect(html).toContain('method="POST"');
    expect(html).toContain(`action="?t=${encodeURIComponent(token)}"`);
    expect(html).toContain('name="scope" value="all"');
    // The question names the sequence the button unsubscribes from when "all" is left unticked.
    expect(html).toContain("Stop receiving the \u201ca\u201d emails?");
  });

  it("the French page speaks French and lists one checkbox per marketing sequence", async () => {
    const fr = await makeAuth({
      ...options,
      unsubscribe: { locale: "fr" },
      sequences: [
        ...options.sequences,
        sequence("tx", {
          start: on("signup"),
          steps: [step("1d", { id: "1d", category: "transactional", template: () => ({ subject: "s", text: "t" }) })],
        }),
      ],
    });
    try {
      const u8 = (
        await fr.adapter.create<{ id: string }>({
          model: "user",
          data: { name: "u8", email: "u8@t.test", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
        })
      ).id;
      const token = await signUnsubscribe(secret, u8, "a");
      const html = await (await fr.auth.handler(new Request(url(token)))).text();
      expect(html).toContain('lang="fr"');
      expect(html).toContain("Se désabonner");
      const done = await fr.auth.handler(
        new Request(url(token), { method: "POST", headers: form, body: "List-Unsubscribe=One-Click" }),
      );
      expect(await done.text()).toContain("Votre désabonnement est enregistré.");
      expect(html).toContain('name="keep:a"');
      expect(html).toContain('<input type="hidden" name="shown:a" value="1">');
      expect(html).not.toContain('name="keep:tx"');
      expect(html).toContain('name="scope" value="all"');
      expect(html).toContain(`action="unsubscribe/choices?t=${encodeURIComponent(token)}"`);
      const bad = await fr.auth.handler(new Request(url("nope")));
      expect(await bad.text()).toContain("invalide");
    } finally {
      await fr.close();
    }
  });

  it("the choices form turns off every sequence left unchecked and never turns one on", async () => {
    const own = await makeAuth({
      ...options,
      sequences: [
        ...options.sequences,
        sequence("b", {
          start: on("signup"),
          steps: [step("1d", { id: "1d", template: () => ({ subject: "s", text: "t" }) })],
        }),
        // Deployed after the page loaded: the form never showed it.
        sequence("c", {
          start: on("signup"),
          steps: [step("1d", { id: "1d", template: () => ({ subject: "s", text: "t" }) })],
        }),
      ],
    });
    try {
      const s = createStore(own.adapter);
      const id = (
        await own.adapter.create<{ id: string }>({
          model: "user",
          data: { name: "c", email: "c@t.test", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
        })
      ).id;
      await s.unsubscribe(id, "b", "user");
      const token = await signUnsubscribe(secret, id, "a");
      const choices = `http://localhost:3000/api/auth/nudge/unsubscribe/choices?t=${encodeURIComponent(token)}`;
      // The page showed "a" (b was already off, c did not exist yet); "a" is left unchecked: a is turned off,
      // b stays off, c stays on.
      const res = await own.auth.handler(new Request(choices, { method: "POST", headers: form, body: "shown%3Aa=1" }));
      expect(res.status).toBe(200);
      expect(await s.isUnsubscribed(id, "a")).toBe(true);
      expect(await s.isUnsubscribed(id, "b")).toBe(true);
      expect(await s.isUnsubscribed(id, "c")).toBe(false);
      await s.unsubscribe(id, "suppressed", "bounce");
      await s.resubscribe(id, "a");
      const suppressed = await own.auth.handler(new Request(choices, { method: "POST", headers: form, body: "" }));
      expect(await suppressed.text()).toContain("This address no longer receives our emails.");
      expect(await s.isUnsubscribed(id, "a")).toBe(false);
      expect(
        (
          await own.auth.handler(
            new Request(choices.replace(token, "nope"), { method: "POST", headers: form, body: "" }),
          )
        ).status,
      ).toBe(400);
    } finally {
      await own.close();
    }
  });

  it("with all already off, the page shows no choices and the choices form writes nothing", async () => {
    const id = await mkUser("allOff");
    await store().unsubscribe(id, "all", "user");
    const token = await signUnsubscribe(secret, id, "a");
    const html = await (await ctx.auth.handler(new Request(url(token)))).text();
    expect(html).toContain("You are unsubscribed.");
    expect(html).not.toContain('name="keep:a"');
    const choices = `http://localhost:3000/api/auth/nudge/unsubscribe/choices?t=${encodeURIComponent(token)}`;
    const res = await ctx.auth.handler(new Request(choices, { method: "POST", headers: form, body: "" }));
    expect(await res.text()).toContain("You are unsubscribed.");
    expect((await store().listUnsubscribes(id)).map((r) => r.scope)).toEqual(["all"]);
  });

  it("the choices form for a deleted user answers the invalid link page, not saved", async () => {
    const token = await signUnsubscribe(secret, "deleted-user", "a");
    const choices = `http://localhost:3000/api/auth/nudge/unsubscribe/choices?t=${encodeURIComponent(token)}`;
    const res = await ctx.auth.handler(new Request(choices, { method: "POST", headers: form, body: "" }));
    expect(res.status).toBe(400);
    expect(await res.text()).toContain("This unsubscribe link is invalid or incomplete.");
  });

  it("the page for a deleted user answers the invalid link page, no form", async () => {
    const token = await signUnsubscribe(secret, "deleted-user", "a");
    const res = await ctx.auth.handler(new Request(url(token)));
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toContain("This unsubscribe link is invalid or incomplete.");
    expect(html).not.toContain("<form");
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
    const own = await makeAuth({ ...options, unsubscribe: { redirectTo: "https://app.test/bye?from=mail" } });
    try {
      const token = await signUnsubscribe(secret, "u4", "a");
      const res = await own.auth.handler(new Request(url(token)));
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`https://app.test/bye?from=mail&t=${encodeURIComponent(token)}`);
    } finally {
      await own.close();
    }
  });
});
