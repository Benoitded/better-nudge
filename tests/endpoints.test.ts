import { betterAuth } from "better-auth";
import type { BetterAuthOptions } from "better-auth/types";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { last, on, sequence, step, ValidationError } from "../src/define";
import { withPreviewAssets } from "../src/endpoints/admin";
import { resolveRequest } from "../src/endpoints/shared";
import { NUDGE_ERROR_CODES } from "../src/errors";
import { nudge } from "../src/plugin";
import { escapeHtml } from "../src/render";
import { createStore } from "../src/store";
import type { NudgeOptions, OutgoingEmail } from "../src/types";
import { linkSecret, signUnsubscribe, verifyUnsubscribe } from "../src/unsubscribe";
import { makeAuth } from "./helpers/makeAuth";

const secret = "endpoints-secret-endpoints-secret-1234";
const sent: OutgoingEmail[] = [];
const options: NudgeOptions = {
  secret,
  from: "from@example.com",
  canReceive: () => true,
  send: async (e) => {
    sent.push(e);
    return { id: "p1" };
  },
  sequences: [
    sequence("welcome", {
      start: on("signup"),
      mode: "dry_run",
      steps: [
        step("1d", {
          id: "1d",
          preview: { data: { plan: "pro" } },
          template: ({ user, data, unsubscribeUrl }) => ({
            subject: `Hi ${user.email} ${String(data.plan)}`,
            text: `bye ${unsubscribeUrl}`,
          }),
        }),
        step("2d", { id: "2d", category: "transactional", template: () => ({ subject: "t", html: "<p>t</p>" }) }),
      ],
    }),
    // Off: no run or plan touches it; the playground tests render it.
    sequence("playground", {
      start: last("search"),
      stopWhen: [on("purchase"), () => false],
      mode: "off",
      steps: [
        step("3d", {
          id: "city",
          preview: { name: "Sam", locale: "fr", data: { city: "Lyon", count: 3 } },
          template: ({ user, data, unsubscribeUrl, locale }) => {
            const city = String(data.city ?? "your area");
            return {
              subject: `${user.name || "Hi"}, news in ${city} (${locale})`,
              html: `<p>Hi ${escapeHtml(user.name ?? "")}, ${escapeHtml(city)} has news.</p><a href="https://x.test/s?c=${encodeURIComponent(city)}">See</a><a href="${unsubscribeUrl}">Unsubscribe</a>`,
              text: `${String(data.count)} new in ${city.toUpperCase()}`,
            };
          },
        }),
      ],
    }),
    // Off: a template reading the app's own user field, with an inline logo.
    sequence("custom", {
      start: on("signup"),
      mode: "off",
      steps: [
        step("1d", {
          id: "hello",
          preview: { user: { prenom: "Camille", email: "victim@example.com", id: "victim" } },
          template: ({ user }) => ({
            subject: `Bonjour ${String(user.prenom ?? "vous")}`,
            html: `<img src="cid:logo" alt=""><div style="background:url('cid:bg')"></div><img src="cid:other"><p>${escapeHtml(String(user.prenom ?? ""))}</p>`,
          }),
        }),
      ],
    }),
    // Off: its template takes a value apart, as real ones do, and throws on anything but a URL.
    sequence("breaks", {
      start: on("signup"),
      mode: "off",
      steps: [
        step("1d", {
          id: "link",
          preview: { data: { link: "https://x.test/a" } },
          template: ({ data }) => ({ subject: `Open ${new URL(String(data.link)).host}`, text: "t" }),
        }),
      ],
    }),
  ],
  previewAssets: { logo: "https://x.test/logo.png", bg: "https://x.test/a b.png" },
};

let ctx: Awaited<ReturnType<typeof makeAuth>>;
let adminH: Headers;
let userH: Headers;
let adminId: string;
let userId: string;

const EXTRA: Partial<BetterAuthOptions> = {
  emailAndPassword: { enabled: true },
  user: { additionalFields: { role: { type: "string", required: false } } },
};
const url = (p: string) => `http://localhost:3000/api/auth${p}`;
const call = (p: string, h: Headers, init: RequestInit = {}) =>
  ctx.auth.handler(
    new Request(url(p), { ...init, headers: { ...Object.fromEntries(h), ...(init.headers as object) } }),
  );
const post = (p: string, h: Headers, body: unknown) =>
  call(p, h, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

async function signUp(email: string) {
  const res = await ctx.auth.api.signUpEmail({
    body: { email, password: "password-1234", name: email },
    returnHeaders: true,
  });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { id: res.response.user.id, headers: new Headers({ cookie, origin: "http://localhost:3000" }) };
}

beforeAll(async () => {
  // The admin plugin is not installed, so the test adds the `role` column itself.
  ctx = await makeAuth(options, EXTRA);
  ({ id: adminId, headers: adminH } = await signUp("admin@example.com"));
  ({ id: userId, headers: userH } = await signUp("user@example.com"));
  await ctx.adapter.update({ model: "user", where: [{ field: "id", value: adminId }], update: { role: "admin" } });
});
afterAll(() => ctx.close());

describe("nudge options", () => {
  it("refuses a secret shorter than 32 characters", async () => {
    const { nudge } = await import("../src/plugin");
    expect(() => nudge({ ...options, secret: "short" })).toThrow("nudge secret must be at least 32 characters");
  });

  it("refuses a cronSecret shorter than 16 characters and bad clientEvents", async () => {
    const { nudge } = await import("../src/plugin");
    expect(() => nudge({ ...options, cronSecret: "short" })).toThrow("nudge cronSecret must be at least 16 characters");
    for (const e of ["signup", "login", "email_verified"]) {
      expect(() => nudge({ ...options, clientEvents: [e] })).toThrow(`clientEvents cannot contain reserved event ${e}`);
    }
    expect(() => nudge({ ...options, clientEvents: ["Bad Name"] })).toThrow("invalid event name: Bad Name");
  });

  it("refuses marketing steps without canReceive, and needs none for transactional ones", async () => {
    const { nudge } = await import("../src/plugin");
    const { canReceive: _, ...noConsent } = options;
    expect(() => nudge(noConsent)).toThrow("marketing steps need canReceive");
    const receipt = sequence("receipt", {
      start: on("signup"),
      steps: [step("1d", { id: "1d", category: "transactional", template: () => ({ subject: "s", text: "t" }) })],
    });
    expect(() => nudge({ ...noConsent, sequences: [receipt] })).not.toThrow();
  });
});

describe("link secret", () => {
  const { secret: _, ...noSecret } = options;

  it("without secret, links are signed with a key derived from Better Auth's secret, never the raw one", async () => {
    const h = await makeAuth(noSecret);
    try {
      const authSecret = (await h.auth.$context).secret;
      const page = (t: string) =>
        h.auth.handler(new Request(url(`/nudge/unsubscribe?t=${encodeURIComponent(t)}`))).then((r) => r.status);
      const u = await h.adapter.create<{ id: string }>({
        model: "user",
        data: { name: "l", email: "l@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      });
      expect(await page(await signUnsubscribe(await linkSecret(undefined, authSecret), u.id, "welcome"))).toBe(200);
      expect(await page(await signUnsubscribe(authSecret, u.id, "welcome"))).toBe(400);
    } finally {
      await h.close();
    }
  });

  it("after a versioned rotation, links signed under an older secret still open; an unknown secret's do not", async () => {
    const [current, previous, unknown] = ["current", "previous", "unknown"].map((v) => `${v}-secret-`.padEnd(40, "x"));
    const legacy = "test-secret-test-secret-test-secret";
    const h = await makeAuth(noSecret, {
      secrets: [
        { version: 2, value: current },
        { version: 1, value: previous },
      ],
    });
    try {
      const page = (t: string) =>
        h.auth.handler(new Request(url(`/nudge/unsubscribe?t=${encodeURIComponent(t)}`))).then((r) => r.status);
      const u = await h.adapter.create<{ id: string }>({
        model: "user",
        data: { name: "r", email: "r@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      });
      const link = async (authSecret: string) =>
        signUnsubscribe(await linkSecret(undefined, authSecret), u.id, "welcome");
      // New links are signed with the key of the current version.
      expect((await resolveRequest(noSecret, { context: await h.auth.$context })).secret).toBe(
        await linkSecret(undefined, current),
      );
      expect(await page(await link(current))).toBe(200);
      expect(await page(await link(previous))).toBe(200);
      expect(await page(await link(legacy))).toBe(200);
      expect(await page(await link(unknown))).toBe(400);
    } finally {
      await h.close();
    }
  });

  it("an explicit secret wins, and a short one throws ValidationError", () => {
    expect(() => nudge({ ...options, secret: "short" })).toThrow(ValidationError);
  });

  it("a short Better Auth secret leaves auth working and turns the plugin off: one error at startup, NUDGE_DISABLED on its routes", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const h = await makeAuth(
      { ...noSecret, cronSecret: "c".repeat(16) },
      { secret: "too-short", emailAndPassword: { enabled: true } },
    );
    try {
      // Once, at startup (Better Auth may log its own warning about the secret too).
      const ours = error.mock.calls.map((c) => String(c[0])).filter((m) => m.startsWith("[better-nudge]"));
      expect(ours).toEqual([expect.stringContaining("[better-nudge] disabled: set Better Auth's secret")]);
      // Sign-up and sign-in are untouched.
      const email = "short@example.com";
      await h.auth.api.signUpEmail({ body: { email, password: "password-1234", name: "s" } });
      const signIn = await h.auth.api.signInEmail({ body: { email, password: "password-1234" }, returnHeaders: true });
      const cookie = signIn.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      // Tracking still records: the activity is there for when the secret is fixed.
      const tracked = await h.auth.handler(
        new Request(url("/nudge/track"), {
          method: "POST",
          headers: { cookie, origin: "http://localhost:3000", "content-type": "application/json" },
          body: JSON.stringify({ event: "x" }),
        }),
      );
      expect(tracked.status).not.toBe(503);
      const disabled = {
        message: expect.stringContaining("better-nudge is disabled: set Better Auth's secret"),
        code: "NUDGE_DISABLED",
      };
      const cron = await h.auth.handler(
        new Request(url("/nudge/run"), { headers: { authorization: `Bearer ${"c".repeat(16)}` } }),
      );
      expect(cron.status).toBe(503);
      expect(await cron.json()).toEqual(disabled);
      await expect(h.auth.api.nudgeRun()).rejects.toMatchObject({ statusCode: 503, body: disabled });
      const link = await h.auth.handler(new Request(url("/nudge/unsubscribe?t=x.y")));
      expect(link.status).toBe(503);
      expect(await link.json()).toEqual(disabled);
      const prefs = await h.auth.handler(new Request(url("/nudge/preferences?t=x.y")));
      expect(await prefs.json()).toEqual(disabled);
    } finally {
      error.mockRestore();
      await h.close();
    }
  });

  it("refuses Better Auth's public default secret as the link key source, unless secret is set, without failing startup", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    vi.stubEnv("AUTH_SECRET", "");
    vi.stubEnv("BETTER_AUTH_SECRETS", "");
    try {
      const make = (o: NudgeOptions) => betterAuth({ baseURL: "http://localhost:3000", plugins: [nudge(o)] });
      expect((await make(options).$context).secret).toBe("better-auth-secret-12345678901234567890");
      expect(error).not.toHaveBeenCalled();
      const auth = make(noSecret);
      await auth.$context;
      expect(error.mock.calls.some((c) => String(c[0]).includes("public default secret"))).toBe(true);
      await expect(auth.api.nudgeRun()).rejects.toMatchObject({ body: { code: "NUDGE_DISABLED" } });
    } finally {
      vi.unstubAllEnvs();
      warn.mockRestore();
      error.mockRestore();
    }
  });
});

describe("error codes and rate limits", () => {
  it("declares $ERROR_CODES and rate limits on the public routes", () => {
    const plugin = nudge(options);
    expect(plugin.$ERROR_CODES.USER_NOT_FOUND).toEqual({ code: "USER_NOT_FOUND", message: "user not found" });
    const rule = (path: string) => plugin.rateLimit.find((r) => r.pathMatcher(path));
    expect(rule("/nudge/track")).toMatchObject({ window: 60, max: 60 });
    // Without a rule, Better Auth's global limit would apply: one-click unsubscribes get a ceiling no one reaches.
    expect(rule("/nudge/unsubscribe")).toMatchObject({ max: 1_000_000 });
    expect(rule("/nudge/unsubscribe/choices")).toMatchObject({ max: 1_000_000 });
    expect(rule("/nudge/preferences/update")).toMatchObject({ window: 60, max: 30 });
    expect(rule("/nudge/run")).toBeUndefined();
    expect(Object.keys(NUDGE_ERROR_CODES).every((k) => /^[A-Z_]+$/.test(k))).toBe(true);
  });

  it("answers 429 past the limit, and Better Auth's customRules override it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = await makeAuth(options, {
      rateLimit: { enabled: true, customRules: { "/nudge/preferences": { window: 60, max: 2 } } },
    });
    try {
      const hit = () => h.auth.handler(new Request(url("/nudge/preferences?t=x"))).then((r) => r.status);
      expect([await hit(), await hit(), await hit()]).toEqual([401, 401, 429]);
    } finally {
      await h.close();
      warn.mockRestore();
    }
  });

  it("never limits one-click unsubscribes, which mail providers send from shared IPs", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const h = await makeAuth(options, { rateLimit: { enabled: true } });
    try {
      const now = new Date();
      const ids: string[] = [];
      for (let i = 0; i < 15; i++) {
        const u = await h.adapter.create<{ id: string }>({
          model: "user",
          data: { name: `r${i}`, email: `r${i}@example.com`, emailVerified: true, createdAt: now, updatedAt: now },
        });
        ids.push(u.id);
      }
      const statuses: number[] = [];
      for (const id of ids) {
        const t = await signUnsubscribe(secret, id, "welcome");
        const res = await h.auth.handler(
          new Request(url(`/nudge/unsubscribe?t=${encodeURIComponent(t)}`), {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": "203.0.113.7" },
            body: "List-Unsubscribe=One-Click",
          }),
        );
        statuses.push(res.status);
      }
      expect(statuses).toEqual(ids.map(() => 200));
      const store = createStore(h.adapter);
      for (const id of ids) expect((await store.listUnsubscribes(id)).map((r) => r.scope)).toEqual(["all"]);
    } finally {
      await h.close();
      warn.mockRestore();
    }
  });
});

describe("resolveRequest", () => {
  const at = (baseURL: string) => ({ context: { baseURL, secret: "a".repeat(32), options: {} } });
  it("strips a trailing slash from appUrl and needs appUrl or a baseURL", async () => {
    expect((await resolveRequest({ ...options, appUrl: "https://app.test/" }, at(""))).appUrl).toBe("https://app.test");
    expect((await resolveRequest(options, at("http://localhost:3000/api/auth"))).appUrl).toBe("http://localhost:3000");
    await expect(resolveRequest(options, at(""))).rejects.toThrow("nudge needs appUrl or a Better Auth baseURL");
  });

  it("derives the link key from Better Auth's secret unless secret is set", async () => {
    const { secret: _, ...noSecret } = options;
    const derived = (await resolveRequest(noSecret, at("http://x.test"))).secret;
    expect(derived).not.toBe("a".repeat(32));
    expect(derived).toHaveLength(43);
    expect((await resolveRequest(noSecret, at("http://x.test"))).secret).toBe(derived);
    expect((await resolveRequest(options, at("http://x.test"))).secret).toBe(options.secret);
  });
});

describe("cron route", () => {
  const info = vi.spyOn(console, "info").mockImplementation(() => {});
  const cron = "c".repeat(16);
  const hit = (c: Awaited<ReturnType<typeof makeAuth>>, auth?: string, method = "GET") =>
    c.auth.handler(new Request(url("/nudge/run"), { method, headers: auth ? { authorization: auth } : {} }));
  let withCron: Awaited<ReturnType<typeof makeAuth>>;
  beforeAll(async () => {
    withCron = await makeAuth({ ...options, cronSecret: cron });
  });
  afterAll(() => withCron.close());

  it("401 without bearer, with a wrong scheme or a wrong token; the report with the right one, on GET and POST", async () => {
    for (const bad of [undefined, `Basic ${cron}`, "Bearer nope", `Bearer ${cron}x`, "Bearer undefined"]) {
      const res = await hit(withCron, bad);
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ message: "unauthorized", code: "UNAUTHORIZED" });
    }
    // The POST has no body and no content-type, like a cron's.
    for (const method of ["GET", "POST"]) {
      const ok = await hit(withCron, `Bearer ${cron}`, method);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toMatchObject({ tripped: false, perSequence: { welcome: expect.any(Object) } });
    }
    expect(info).toHaveBeenCalled();
  });

  it("is disabled without cronSecret, even with the main secret", async () => {
    const r = await hit(ctx, `Bearer ${secret}`);
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ message: "cron route disabled: set cronSecret", code: "CRON_DISABLED" });
  });

  it("nudgeRun runs from the server without a header", async () => {
    expect(await ctx.auth.api.nudgeRun()).toMatchObject({ perSequence: expect.any(Object) });
  });
});

describe("admin routes", () => {
  const routes: Array<[string, string, unknown?]> = [
    ["GET", "/nudge/admin/sequences"],
    ["POST", "/nudge/admin/mode", { sequence: "welcome", mode: "dry_run" }],
    ["GET", "/nudge/admin/plan"],
    ["GET", "/nudge/admin/sends"],
    ["GET", "/nudge/admin/user?email=user@example.com"],
    ["POST", "/nudge/admin/preview", { sequence: "welcome", step: "1d" }],
    ["POST", "/nudge/admin/test-send", { sequence: "welcome", step: "1d" }],
    // A thunk: userId is only known once beforeAll ran. Resubscribing with no row is a no-op.
    ["POST", "/nudge/admin/unsubscribe", () => ({ userId, scope: "welcome", subscribed: true })],
  ];
  const hit = (h: Headers, [method, path, body]: (typeof routes)[number]) =>
    method === "GET" ? call(path, h) : post(path, h, typeof body === "function" ? body() : body);

  it("401 without a session, 403 as a normal user, 200 as admin", async () => {
    sent.length = 0;
    for (const r of routes) {
      expect((await hit(new Headers(), r)).status, `${r[1]} anonymous`).toBe(401);
      const res = await hit(userH, r);
      expect(res.status, `${r[1]} user`).toBe(403);
      expect(await res.json()).toEqual({ message: "forbidden", code: "FORBIDDEN" });
      expect((await hit(adminH, r)).status, `${r[1]} admin`).toBe(200);
    }
  });

  it("the default isAdmin reads comma-separated roles", async () => {
    const { id, headers } = await signUp("multi@example.com");
    await ctx.adapter.update({ model: "user", where: [{ field: "id", value: id }], update: { role: "user,admin" } });
    expect((await call("/nudge/admin/sequences", headers)).status).toBe(200);
    await ctx.adapter.update({ model: "user", where: [{ field: "id", value: id }], update: { role: "user, admin" } });
    expect((await call("/nudge/admin/sequences", headers)).status).toBe(200);
    await ctx.adapter.update({ model: "user", where: [{ field: "id", value: id }], update: { role: "administrator" } });
    expect((await call("/nudge/admin/sequences", headers)).status).toBe(403);
  });

  it("setMode then sequences shows source admin and the new mode; bad input is refused", async () => {
    const before = await ctx.auth.api.nudgeAdminSequences({ headers: adminH });
    expect(before.sequences[0]).toMatchObject({
      id: "welcome",
      steps: [
        { id: "1d", after: "1d", category: "marketing" },
        { id: "2d", after: "2d", category: "transactional" },
      ],
      counts: { sent30d: 0, dryRun30d: 0, failed30d: 0 },
    });
    expect(before.sequences[0].counts).not.toHaveProperty("sent7d");
    await ctx.auth.api.nudgeAdminSetMode({ headers: adminH, body: { sequence: "welcome", mode: "live" } });
    const after = await ctx.auth.api.nudgeAdminSequences({ headers: adminH });
    expect(after.sequences[0]).toMatchObject({ mode: "live", source: "admin" });
    expect((await post("/nudge/admin/mode", adminH, { sequence: "welcome", mode: "on" })).status).toBe(400);
    const unknown = await post("/nudge/admin/mode", adminH, { sequence: "nope", mode: "off" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ message: "unknown sequence", code: "UNKNOWN_SEQUENCE" });
    await ctx.auth.api.nudgeAdminSetMode({ headers: adminH, body: { sequence: "welcome", mode: "dry_run" } });
  });

  it("preview without userId uses step.preview and the admin as user; marketing gets an unsubscribe link", async () => {
    const out = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: { sequence: "welcome", step: "1d" } });
    expect(out.subject).toBe("Hi admin@example.com pro");
    expect(out.text).toContain("http://localhost:3000/api/auth/nudge/unsubscribe?t=");
    const t = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: { sequence: "welcome", step: "2d" } });
    expect(t.html).toBe("<p>t</p>");
  });

  it("sequences: 30 daily buckets, counts per step, start and stop rules, unsubscribes and the sender", async () => {
    const store = createStore(ctx.adapter);
    const row = (key: string, status: string, stepId: string) => ({
      key,
      userId,
      sequence: "welcome",
      step: stepId,
      anchor: new Date(),
      mode: "live",
      category: "marketing",
      status,
      retryable: false,
      to: "user@example.com",
      subject: "s",
      attempts: 1,
      createdAt: new Date(),
    });
    await ctx.adapter.create({ model: "nudgeSend", data: row("daily-1", "sent", "1d") });
    await ctx.adapter.create({ model: "nudgeSend", data: row("daily-2", "failed", "2d") });
    await ctx.adapter.create({
      model: "nudgeSend",
      data: { ...row("daily-old", "sent", "1d"), createdAt: new Date(Date.now() - 40 * 86_400_000) },
    });
    await store.unsubscribe(userId, "playground", "user");
    try {
      const out = await ctx.auth.api.nudgeAdminSequences({ headers: adminH });
      const welcome = out.sequences[0];
      expect(welcome.daily).toHaveLength(30);
      expect(welcome.daily[29]).toMatchObject({
        date: new Date().toISOString().slice(0, 10),
        counted: true,
        sent: 1,
        failed: 1,
      });
      expect(welcome.daily.reduce((n, d) => n + d.sent, 0)).toBe(welcome.counts.sent30d);
      expect(welcome.counts).toMatchObject({ sent30d: 1, failed30d: 1, dryRun30d: 0 });
      expect(welcome.steps.map((s) => s.counts)).toEqual([
        { sent30d: 1, dryRun30d: 0, failed30d: 0 },
        { sent30d: 0, dryRun30d: 0, failed30d: 1 },
      ]);
      expect(welcome).toMatchObject({ scope: "user", start: { kind: "first", event: "signup" }, stopWhen: [] });
      expect(out.sequences[1]).toMatchObject({
        start: { kind: "last", event: "search" },
        stopWhen: [{ kind: "first", event: "purchase" }, { kind: "custom" }],
        steps: [{ preview: { name: "Sam", data: { city: "Lyon", count: 3 } } }],
      });
      expect(out).toMatchObject({ unsubscribes30d: 1, sendToUnverified: false, from: "from@example.com" });
    } finally {
      await ctx.adapter.deleteMany({
        model: "nudgeSend",
        where: [{ field: "key", operator: "starts_with", value: "daily-" }],
      });
      await store.resubscribe(userId, "playground");
    }
  });

  it("dailyCounts marks the days a capped read may have cut as not counted, all 30 always there", async () => {
    const { dailyCounts } = await import("../src/endpoints/admin");
    const start = Date.UTC(2026, 10, 1);
    const at = (day: number, hour = 12) => new Date(start + day * 86_400_000 + hour * 3_600_000);
    const rows = [
      { createdAt: at(29), status: "sent" as const },
      { createdAt: at(28), status: "dry_run" as const },
      { createdAt: at(27), status: "failed" as const },
    ];
    expect(dailyCounts(rows, start, false).every((d) => d.counted)).toBe(true);
    const capped = dailyCounts(rows, start, true);
    expect(capped).toHaveLength(30);
    expect(capped[0]).toEqual({ date: "2026-11-01", counted: false, sent: 0, dryRun: 0, failed: 0 });
    expect(capped.filter((d) => d.counted)).toEqual([
      { date: "2026-11-29", counted: true, sent: 0, dryRun: 1, failed: 0 },
      { date: "2026-11-30", counted: true, sent: 1, dryRun: 0, failed: 0 },
    ]);
    // The day of the oldest row read may be partial: not counted, never shown short.
    expect(capped[27]).toMatchObject({ date: "2026-11-28", counted: false, failed: 0 });
  });

  it("sequences reads each sequence once, and counts with count() only when the read hits the cap", async () => {
    const original = ctx.adapter.findMany.bind(ctx.adapter);
    const findMany = vi.spyOn(ctx.adapter, "findMany");
    const count = vi.spyOn(ctx.adapter, "count");
    const sendReads = () => findMany.mock.calls.filter(([q]) => q.model === "nudgeSend");
    try {
      await ctx.auth.api.nudgeAdminSequences({ headers: adminH });
      expect(sendReads()).toHaveLength(options.sequences.length);
      expect(sendReads()[0][0].select).toEqual(["createdAt", "status", "step"]);
      // Below the cap only the unsubscribes are counted: the 30 day counts come from the rows read.
      expect(count.mock.calls.map(([q]) => q.model)).toEqual(["nudgeUnsubscribe"]);

      // At the cap (10,000 rows) the welcome counts are count() queries: 3 for the sequence, 3 per step.
      findMany.mockClear();
      count.mockClear();
      const full = Array.from({ length: 10_000 }, () => ({ createdAt: new Date(), status: "sent", step: "1d" }));
      findMany.mockImplementation((async (q: Parameters<typeof original>[0]) =>
        q.model === "nudgeSend" && q.where?.[0]?.value === "welcome" ? full : original(q)) as typeof original);
      const out = await ctx.auth.api.nudgeAdminSequences({ headers: adminH });
      expect(count.mock.calls.filter(([q]) => q.model === "nudgeSend")).toHaveLength(3 + 3 * 2);
      // The day of the oldest row read and those before it are not counted; the totals come from count().
      expect(out.sequences[0].daily.filter((d) => d.counted)).toHaveLength(0);
      expect(out.sequences[0].counts).toEqual({ sent30d: 0, dryRun30d: 0, failed30d: 0 });
    } finally {
      findMany.mockRestore();
      count.mockRestore();
    }
  });

  it("preview renders the step's sample values, overridden by the body's; a test send uses the same", async () => {
    const ref = { sequence: "playground", step: "city" };
    const dflt = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: ref });
    expect(dflt).toMatchObject({
      subject: "Sam, news in Lyon (fr)",
      from: "from@example.com",
      to: "admin@example.com",
    });
    const typed = await ctx.auth.api.nudgeAdminPreview({
      headers: adminH,
      body: { ...ref, sample: { name: "", data: { city: "Nantes" } }, locale: "en" },
    });
    // An empty name is kept, so the template's fallback shows.
    expect(typed.subject).toBe("Hi, news in Nantes (en)");
    sent.length = 0;
    await ctx.auth.api.nudgeAdminTestSend({ headers: adminH, body: { ...ref, sample: { name: "Zoé" } } });
    expect(sent[0].subject).toBe("[test] Zoé, news in Lyon (fr)");
    // No null name: leave the field out to use the step's own.
    for (const sample of ["x", { name: 3 }, { name: null }, { data: [] }, { organization: { name: 1 } }]) {
      expect((await post("/nudge/admin/preview", adminH, { ...ref, sample })).status).toBe(400);
    }
    expect((await post("/nudge/admin/preview", adminH, { ...ref, marks: "yes" })).status).toBe(400);
  });

  it("preview with marks tells where each value went: spans in text, attributes untouched, a transformed field unmapped", async () => {
    const out = await ctx.auth.api.nudgeAdminPreview({
      headers: adminH,
      body: {
        sequence: "playground",
        step: "city",
        sample: { name: "Sam & Co", data: { city: "Saint Malo" } },
        marks: true,
      },
    });
    expect(out.marked?.subject).toEqual([
      { text: "Sam & Co", path: "user.name" },
      { text: ", news in " },
      { text: "Saint Malo", path: "data.city" },
      { text: " (fr)" },
    ]);
    const html = out.marked?.html as string;
    expect(html).toContain('Hi <span data-nudge-var="user.name">Sam &amp; Co</span>, ');
    expect(html).toContain('<span data-nudge-var="data.city">Saint Malo</span> has news');
    // Inside a tag the value stays as the template wrote it: URL-encoded, and the unsubscribe link whole.
    expect(html).toContain('href="https://x.test/s?c=Saint%20Malo"');
    expect(html).toContain('href="http://localhost:3000/api/auth/nudge/unsubscribe?t=');
    expect(html.replace(/<\/?span[^>]*>/g, "")).toBe(out.html);
    // The text upper-cases the city: it cannot be mapped, and says so rather than guessing.
    expect(out.marked?.text).toBeNull();
    const plain = await ctx.auth.api.nudgeAdminPreview({
      headers: adminH,
      body: { sequence: "playground", step: "city" },
    });
    expect(plain).not.toHaveProperty("marked");
  });

  it("preview with marks still answers when the template throws on a marker: the fields are unmapped", async () => {
    const ref = { sequence: "breaks", step: "link" };
    const out = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: { ...ref, marks: true } });
    expect(out.subject).toBe("Open x.test");
    expect(out.marked).toEqual({ subject: null, html: null, text: null });
    // The real render still fails the request when it throws.
    const bad = await post("/nudge/admin/preview", adminH, { ...ref, sample: { data: { link: "nope" } } });
    expect(bad.status).toBe(422);
    expect((await bad.json()).code).toBe("TEMPLATE_FAILED");
  });

  it("preview for a real person uses only their own data, never the step's samples", async () => {
    const ref = { sequence: "playground", step: "city", userId, locale: "en" };
    const none = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: ref });
    expect(none.subject).toBe("user@example.com, news in your area (en)");
    expect(none.text).toBe("undefined new in YOUR AREA");
    await createStore(ctx.adapter).upsertActivity(userId, "search", new Date(), { city: "Brest" });
    const own = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: ref });
    expect(own.subject).toBe("user@example.com, news in Brest (en)");
  });

  it("preview fills the app's own user fields from preview.user, marks them, and keeps the admin as recipient", async () => {
    const ref = { sequence: "custom", step: "hello" };
    const out = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: { ...ref, marks: true } });
    expect(out.subject).toBe("Bonjour Camille");
    expect(out.to).toBe("admin@example.com");
    expect(out.marked?.subject).toEqual([{ text: "Bonjour " }, { text: "Camille", path: "user.prenom" }]);
    const typed = await ctx.auth.api.nudgeAdminPreview({
      headers: adminH,
      body: { ...ref, sample: { user: { prenom: "Léa" } } },
    });
    expect(typed.subject).toBe("Bonjour Léa");
    expect((await post("/nudge/admin/preview", adminH, { ...ref, sample: { user: "x" } })).status).toBe(400);
    sent.length = 0;
    await ctx.auth.api.nudgeAdminTestSend({ headers: adminH, body: { ...ref, sample: { user: { email: "x@y.z" } } } });
    expect(sent[0].to).toBe("admin@example.com");
    // A real person's string fields are marked too.
    const real = await ctx.auth.api.nudgeAdminPreview({
      headers: adminH,
      body: { sequence: "welcome", step: "1d", userId, marks: true },
    });
    expect(real.marked?.subject?.[1]).toEqual({ text: "user@example.com", path: "user.email" });
  });

  it("previewAssets points inline cid: images at their URL in the preview only, never in a send", async () => {
    const ref = { sequence: "custom", step: "hello" };
    const out = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: { ...ref, marks: true } });
    expect(out.html).toContain('<img src="https://x.test/logo.png" alt="">');
    expect(out.html).toContain("url('https://x.test/a%20b.png')");
    // An id it does not know stays as the template wrote it.
    expect(out.html).toContain('<img src="cid:other">');
    expect(out.marked?.html).toContain('<img src="https://x.test/logo.png" alt="">');
    sent.length = 0;
    await ctx.auth.api.nudgeAdminTestSend({ headers: adminH, body: ref });
    expect(sent[0].html).toContain('<img src="cid:logo" alt="">');
    expect(withPreviewAssets('<img src="cid:a">', (id) => (id === "a" ? 'https://x.test/"q"' : undefined))).toBe(
      '<img src="https://x.test/%22q%22">',
    );
    expect(withPreviewAssets('<img src="cid:toString">', { a: "https://x.test" })).toBe('<img src="cid:toString">');
  });

  it("preview with userId reads that user; unknown sequence, step or user is 404", async () => {
    const out = await ctx.auth.api.nudgeAdminPreview({
      headers: adminH,
      body: { sequence: "welcome", step: "1d", userId },
    });
    // The person has no signup data: the step's sample "pro" is never shown as theirs.
    expect(out.subject).toBe("Hi user@example.com undefined");
    for (const body of [
      { sequence: "nope", step: "1d" },
      { sequence: "welcome", step: "9d" },
      { sequence: "welcome", step: "1d", userId: "ghost" },
    ]) {
      expect((await post("/nudge/admin/preview", adminH, body)).status).toBe(404);
    }
  });

  it("test-send calls send once with the [test] prefix, to the admin, and writes no nudgeSend", async () => {
    sent.length = 0;
    const out = await ctx.auth.api.nudgeAdminTestSend({ headers: adminH, body: { sequence: "welcome", step: "1d" } });
    expect(out).toEqual({ ok: true, id: "p1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "admin@example.com", from: "from@example.com", headers: {} });
    expect(sent[0].subject).toBe("[test] Hi admin@example.com pro");
    expect(sent[0].idempotencyKey).toMatch(/^test:/);
    expect(await ctx.adapter.count({ model: "nudgeSend" })).toBe(0);
  });

  it("test-send for a real user still signs the unsubscribe link for the admin", async () => {
    sent.length = 0;
    await ctx.auth.api.nudgeAdminTestSend({ headers: adminH, body: { sequence: "welcome", step: "1d", userId } });
    expect(sent[0].subject).toBe("[test] Hi user@example.com undefined");
    const link = (sent[0].text as string).replace("bye ", "");
    const token = new URL(link).searchParams.get("t") as string;
    expect(await verifyUnsubscribe(secret, token)).toEqual({ userId: adminId, scope: "welcome" });
  });

  it("plan answers the rows due, the counts per sequence, truncated and errors", async () => {
    const plan = await ctx.auth.api.nudgeAdminPlan({ headers: adminH });
    expect(plan).toMatchObject({
      rows: expect.any(Array),
      counts: { welcome: expect.any(Object) },
      stepCounts: { welcome: expect.any(Object) },
      truncated: false,
      errors: {},
    });
  });

  it("test-send answers 502 when send throws", async () => {
    const { auth, close } = await makeAuth({ ...options, send: async () => Promise.reject(new Error("boom")) }, EXTRA);
    try {
      const res = await auth.api.signUpEmail({
        body: { email: "a@x.io", password: "password-1234", name: "a" },
        returnHeaders: true,
      });
      const h = new Headers({
        cookie: res.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; "),
      });
      const { adapter } = await auth.$context;
      await adapter.update({
        model: "user",
        where: [{ field: "id", value: res.response.user.id }],
        update: { role: "admin" },
      });
      const r = await auth.handler(
        new Request(url("/nudge/admin/test-send"), {
          method: "POST",
          headers: { ...Object.fromEntries(h), "content-type": "application/json" },
          body: JSON.stringify({ sequence: "welcome", step: "1d" }),
        }),
      );
      expect(r.status).toBe(502);
      expect(await r.json()).toEqual({ message: "boom", code: "SEND_FAILED" });
    } finally {
      await close();
    }
  });

  it("sends: limit 500 is clamped to 200, a bad status is 400", async () => {
    const store = createStore(ctx.adapter);
    for (let i = 0; i < 205; i++) {
      await store.claimSend({
        key: `k${i}`,
        userId,
        sequence: "welcome",
        step: "1d",
        anchor: new Date(1_700_000_000_000 + i * 1000),
        mode: "dry_run",
        category: "marketing",
        status: "dry_run",
        to: "user@example.com",
        subject: "s",
      });
    }
    const big = await ctx.auth.api.nudgeAdminSends({ headers: adminH, query: { limit: "500" } });
    expect(big.rows).toHaveLength(200);
    expect(big.total).toBe(205);
    const dflt = await ctx.auth.api.nudgeAdminSends({ headers: adminH, query: {} });
    expect(dflt.rows).toHaveLength(50);
    const page = await ctx.auth.api.nudgeAdminSends({ headers: adminH, query: { offset: "200", limit: "0" } });
    expect(page.rows).toHaveLength(1);
    expect((await call("/nudge/admin/sends?status=weird", adminH)).status).toBe(400);
  });
  it("sends: a claimed row older than 2 x sendTimeoutMs + 60s is stuck, a fresh one is not", async () => {
    const store = createStore(ctx.adapter);
    const row = { userId, sequence: "welcome", step: "1d", mode: "live", category: "marketing" } as const;
    await ctx.adapter.create({
      model: "nudgeSend",
      data: {
        ...row,
        key: "stuck-old",
        anchor: new Date(),
        status: "claimed",
        retryable: true,
        to: "stuck@example.com",
        subject: "",
        attempts: 1,
        createdAt: new Date(Date.now() - 2 * 30_000 - 60_000 - 1000),
      },
    });
    await store.claimSend({
      ...row,
      key: "stuck-fresh",
      anchor: new Date(),
      status: "claimed",
      to: "stuck@example.com",
      subject: "",
    });
    const { rows, statusCounts } = await ctx.auth.api.nudgeAdminSends({
      headers: adminH,
      query: { to: "stuck@example.com" },
    });
    expect(Object.fromEntries(rows.map((r) => [r.key, r.stuck]))).toEqual({ "stuck-old": true, "stuck-fresh": false });
    expect(statusCounts).toEqual({ claimed: 2, sent: 0, failed: 0, dry_run: 0, stuck: 1 });
    // "stuck" lists only the old claimed row; `to` matches part of the address, in any case.
    const only = await ctx.auth.api.nudgeAdminSends({ headers: adminH, query: { to: "STUCK@", status: "stuck" } });
    expect(only.rows.map((r) => r.key)).toEqual(["stuck-old"]);
    // The People tab reads the same mark from the user record.
    const other = await signUp("stuck-person@example.com");
    await ctx.adapter.create({
      model: "nudgeSend",
      data: {
        ...row,
        userId: other.id,
        key: "stuck-person",
        anchor: new Date(),
        status: "claimed",
        retryable: true,
        to: "stuck-person@example.com",
        subject: "",
        attempts: 1,
        createdAt: new Date(Date.now() - 2 * 30_000 - 60_000 - 1000),
      },
    });
    const record = await ctx.auth.api.nudgeAdminUser({ headers: adminH, query: { userId: other.id } });
    expect(record.sends.map((r) => [r.key, r.stuck])).toEqual([["stuck-person", true]]);
  });

  it("sends: counts=0 leaves out statusCounts and runs 2 queries instead of 7", async () => {
    const count = vi.spyOn(ctx.adapter, "count");
    const findMany = vi.spyOn(ctx.adapter, "findMany");
    try {
      const first = await ctx.auth.api.nudgeAdminSends({ headers: adminH, query: { sequence: "welcome" } });
      expect(first.statusCounts).toBeDefined();
      expect(count.mock.calls.length + findMany.mock.calls.length).toBe(7);
      count.mockClear();
      findMany.mockClear();
      const page = await ctx.auth.api.nudgeAdminSends({
        headers: adminH,
        query: { sequence: "welcome", offset: "50", counts: "0" },
      });
      expect(page).not.toHaveProperty("statusCounts");
      expect(count.mock.calls.length + findMany.mock.calls.length).toBe(2);
    } finally {
      count.mockRestore();
      findMany.mockRestore();
    }
  });

  it("sends: the address search ignores case on both sides", async () => {
    await ctx.adapter.create({
      model: "nudgeSend",
      data: {
        key: "case-1",
        userId,
        sequence: "welcome",
        step: "1d",
        anchor: new Date(),
        mode: "live",
        category: "marketing",
        status: "sent",
        retryable: false,
        to: "Mixed.Case@Example.com",
        subject: "s",
        attempts: 1,
        createdAt: new Date(),
      },
    });
    try {
      for (const to of ["mixed.case@", "MIXED.CASE@EXAMPLE", "Case@Ex"]) {
        const out = await ctx.auth.api.nudgeAdminSends({ headers: adminH, query: { to } });
        expect(
          out.rows.map((r) => r.key),
          to,
        ).toEqual(["case-1"]);
      }
    } finally {
      await ctx.adapter.deleteMany({ model: "nudgeSend", where: [{ field: "key", value: "case-1" }] });
    }
  });

  it("sends: the list needs no appUrl nor baseURL", async () => {
    const bare = await makeAuth(options, { ...EXTRA, baseURL: undefined });
    try {
      const res = await bare.auth.api.signUpEmail({
        body: { email: "bare@example.com", password: "password-1234", name: "bare" },
        returnHeaders: true,
      });
      const cookie = res.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      const id = res.response.user.id;
      await bare.adapter.update({ model: "user", where: [{ field: "id", value: id }], update: { role: "admin" } });
      const out = await bare.auth.api.nudgeAdminSends({ headers: new Headers({ cookie }), query: {} });
      expect(out).toMatchObject({ rows: [], total: 0 });
    } finally {
      await bare.close();
    }
  });
});
