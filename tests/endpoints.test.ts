import type { BetterAuthOptions } from "better-auth/types";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { on, sequence, step } from "../src/define";
import { resolveRequest } from "../src/endpoints/shared";
import { createStore } from "../src/store";
import type { NudgeOptions, OutgoingEmail } from "../src/types";
import { verifyUnsubscribe } from "../src/unsubscribe";
import { makeAuth } from "./helpers/makeAuth";

const secret = "endpoints-secret-endpoints-secret-1234";
const sent: OutgoingEmail[] = [];
const options: NudgeOptions = {
  secret,
  from: "from@example.com",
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
          preview: { plan: "pro" },
          template: ({ user, data, unsubscribeUrl }) => ({
            subject: `Hi ${user.email} ${String(data.plan)}`,
            text: `bye ${unsubscribeUrl}`,
          }),
        }),
        step("2d", { id: "2d", category: "transactional", template: () => ({ subject: "t", html: "<p>t</p>" }) }),
      ],
    }),
  ],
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
});

describe("resolveRequest", () => {
  const at = (baseURL: string) => ({ context: { baseURL, options: {} } });
  it("strips a trailing slash from appUrl and needs appUrl or a baseURL", () => {
    expect(resolveRequest({ ...options, appUrl: "https://app.test/" }, at("")).appUrl).toBe("https://app.test");
    expect(resolveRequest(options, at("http://localhost:3000/api/auth")).appUrl).toBe("http://localhost:3000");
    expect(() => resolveRequest(options, at(""))).toThrow("nudge needs appUrl or a Better Auth baseURL");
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
      expect(await res.json()).toEqual({ error: "unauthorized" });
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
    expect(await r.json()).toEqual({ error: "cron route disabled: set cronSecret" });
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
      expect(await res.json()).toMatchObject({ error: "forbidden" });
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
      counts: { sent7d: 0, sent30d: 0, dryRun7d: 0, failed7d: 0 },
    });
    await ctx.auth.api.nudgeAdminSetMode({ headers: adminH, body: { sequence: "welcome", mode: "live" } });
    const after = await ctx.auth.api.nudgeAdminSequences({ headers: adminH });
    expect(after.sequences[0]).toMatchObject({ mode: "live", source: "admin" });
    expect((await post("/nudge/admin/mode", adminH, { sequence: "welcome", mode: "on" })).status).toBe(400);
    const unknown = await post("/nudge/admin/mode", adminH, { sequence: "nope", mode: "off" });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ error: "unknown sequence" });
    await ctx.auth.api.nudgeAdminSetMode({ headers: adminH, body: { sequence: "welcome", mode: "dry_run" } });
  });

  it("preview without userId uses step.preview and the admin as user; marketing gets an unsubscribe link", async () => {
    const out = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: { sequence: "welcome", step: "1d" } });
    expect(out.subject).toBe("Hi admin@example.com pro");
    expect(out.text).toContain("http://localhost:3000/api/auth/nudge/unsubscribe?t=");
    const t = await ctx.auth.api.nudgeAdminPreview({ headers: adminH, body: { sequence: "welcome", step: "2d" } });
    expect(t.html).toBe("<p>t</p>");
  });

  it("preview with userId reads that user; unknown sequence, step or user is 404", async () => {
    const out = await ctx.auth.api.nudgeAdminPreview({
      headers: adminH,
      body: { sequence: "welcome", step: "1d", userId },
    });
    expect(out.subject).toBe("Hi user@example.com pro");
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
    expect(sent[0].subject).toBe("[test] Hi user@example.com pro");
    const link = (sent[0].text as string).replace("bye ", "");
    const token = new URL(link).searchParams.get("t") as string;
    expect(await verifyUnsubscribe(secret, token)).toEqual({ userId: adminId, scope: "welcome" });
  });

  it("plan answers the rows due, the counts per sequence, truncated and errors", async () => {
    const plan = await ctx.auth.api.nudgeAdminPlan({ headers: adminH });
    expect(plan).toMatchObject({
      rows: expect.any(Array),
      counts: { welcome: expect.any(Object) },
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
      expect(await r.json()).toMatchObject({ error: "boom" });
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
    const { rows } = await ctx.auth.api.nudgeAdminSends({ headers: adminH, query: { to: "stuck@example.com" } });
    expect(Object.fromEntries(rows.map((r) => [r.key, r.stuck]))).toEqual({ "stuck-old": true, "stuck-fresh": false });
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
      expect(out).toEqual({ rows: [], total: 0 });
    } finally {
      await bare.close();
    }
  });
});
