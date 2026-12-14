import type { BetterAuthOptions } from "better-auth/types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { on, sequence, step } from "../src/define";
import { isAdminByDefault } from "../src/endpoints/admin";
import { createStore } from "../src/store";
import type { NudgeOptions, NudgeUser } from "../src/types";
import { signUnsubscribe } from "../src/unsubscribe";
import { makeAuth } from "./helpers/makeAuth";

const secret = "prefs-secret-prefs-secret-prefs-secret";
const tpl = () => ({ subject: "s", text: "t" });
const options: NudgeOptions = {
  secret,
  from: "from@example.com",
  send: async () => {},
  canReceive: () => true,
  sequences: [
    sequence("welcome", {
      label: "Welcome tips",
      start: on("signup"),
      steps: [step("1d", { id: "1d", template: tpl })],
    }),
    sequence("receipts", {
      start: on("signup"),
      steps: [step("1d", { id: "1d", category: "transactional", template: tpl })],
    }),
    sequence("legacy", { start: on("signup"), mode: "off", steps: [step("1d", { id: "1d", template: tpl })] }),
    sequence("paused", {
      description: "Turned off in the admin",
      start: on("signup"),
      steps: [step("1d", { id: "1d", template: tpl })],
    }),
  ],
};
// Better Auth skips its origin check under test unless told otherwise: turned on, so a cross-origin POST is refused.
const EXTRA: Partial<BetterAuthOptions> = {
  advanced: { disableOriginCheck: false },
  emailAndPassword: { enabled: true },
  user: { additionalFields: { role: { type: "string", required: false } } },
};

let ctx: Awaited<ReturnType<typeof makeAuth>>;
const url = (p: string) => `http://localhost:3000/api/auth${p}`;
/** A session (cookie headers) or an email token. */
type Who = Headers | string;
const withT = (p: string, who: Who) => (typeof who === "string" ? `${p}?t=${encodeURIComponent(who)}` : p);
const headersOf = (who: Who) => (typeof who === "string" ? {} : Object.fromEntries(who));
const get = (p: string, who: Who) => ctx.auth.handler(new Request(url(withT(p, who)), { headers: headersOf(who) }));
const post = (p: string, who: Who, body: unknown) =>
  ctx.auth.handler(
    new Request(url(withT(p, who)), {
      method: "POST",
      headers: { ...headersOf(who), "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
const prefs = async (who: Who) => (await get("/nudge/preferences", who)).json();
const update = (who: Who, body: unknown) => post("/nudge/preferences/update", who, body);
const countUnsubscribes = () => ctx.adapter.count({ model: "nudgeUnsubscribe" });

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

let alice: { id: string; headers: Headers };
let admin: { id: string; headers: Headers };

beforeAll(async () => {
  ctx = await makeAuth(options, EXTRA);
  alice = await signUp("alice@example.com");
  admin = await signUp("admin@example.com");
  await ctx.adapter.update({ model: "user", where: [{ field: "id", value: admin.id }], update: { role: "admin" } });
  await createStore(ctx.adapter).setMode("paused", "off", admin.id);
});
afterAll(() => ctx.close());

describe("isAdminByDefault", () => {
  const user = (role: string | null, id = "u1") => ({ id, email: "a@b.c", role }) as NudgeUser;
  it("follows the admin plugin's adminRoles and adminUserIds, and defaults to admin", () => {
    expect(isAdminByDefault(user("user, admin"))).toBe(true);
    expect(isAdminByDefault(user("user"))).toBe(false);
    const plugins = [{ id: "admin", options: { adminRoles: ["superadmin"], adminUserIds: ["boss"] } }];
    expect(isAdminByDefault(user("admin"), plugins)).toBe(false);
    expect(isAdminByDefault(user("superadmin"), plugins)).toBe(true);
    expect(isAdminByDefault(user(null, "boss"), plugins)).toBe(true);
    expect(isAdminByDefault(user("owner"), [{ id: "admin", options: { adminRoles: "owner,staff" } }])).toBe(true);
  });
});

describe("preferences", () => {
  it("a signed-in user reads and changes preferences", async () => {
    expect(await prefs(alice.headers)).toEqual({
      all: true,
      suppressed: false,
      canResubscribe: true,
      sequences: [{ id: "welcome", label: "Welcome tips", subscribed: true }],
    });
    const off = await update(alice.headers, { scope: "welcome", subscribed: false });
    expect(off.status).toBe(200);
    expect((await prefs(alice.headers)).sequences[0].subscribed).toBe(false);
    const [row] = await createStore(ctx.adapter).listUnsubscribes(alice.id);
    expect(row).toMatchObject({ scope: "welcome", reason: "user" });
    await update(alice.headers, { scope: "welcome", subscribed: true }); // resubscribe deletes the row
    expect(await countUnsubscribes()).toBe(0);
  });

  it("the email token unsubscribes without a session, but only a session resubscribes", async () => {
    const t = await signUnsubscribe(secret, alice.id, "welcome");
    expect((await update(t, { scope: "all", subscribed: false })).status).toBe(200);
    expect(await prefs(t)).toMatchObject({ all: false, suppressed: false, canResubscribe: false });
    // A forwarded email must not opt its reader back in.
    const back = await update(t, { scope: "all", subscribed: true });
    expect(back.status).toBe(403);
    expect(await back.json()).toEqual({ message: "sign in to resubscribe", code: "SIGN_IN_TO_RESUBSCRIBE" });
    expect(await prefs(alice.headers)).toMatchObject({ all: false, canResubscribe: true });
    expect((await update(alice.headers, { scope: "all", subscribed: true })).status).toBe(200);
    expect(await countUnsubscribes()).toBe(0);
  });

  it("a cookie POST from another origin is refused by Better Auth", async () => {
    const res = await ctx.auth.handler(
      new Request(url("/nudge/preferences/update"), {
        method: "POST",
        headers: {
          cookie: alice.headers.get("cookie") as string,
          origin: "https://evil.test",
          "content-type": "application/json",
        },
        body: JSON.stringify({ scope: "all", subscribed: false }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await countUnsubscribes()).toBe(0);
  });

  it("a forged token gets 401, and so does no session", async () => {
    const t = await signUnsubscribe("another-secret-another-secret-another", alice.id, "welcome");
    for (const res of [
      await get("/nudge/preferences", t),
      await update(t, { scope: "all", subscribed: false }),
      await get("/nudge/preferences", new Headers()),
      await update(new Headers(), { scope: "all", subscribed: false }),
    ]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ message: expect.any(String), code: expect.any(String) });
    }
    expect(await countUnsubscribes()).toBe(0);
  });

  it("refuses an unknown scope, suppressed and a non-boolean subscribed", async () => {
    for (const body of [
      { scope: "receipts", subscribed: false },
      { scope: "legacy", subscribed: false },
      { scope: "suppressed", subscribed: false },
      { scope: "nope", subscribed: false },
    ]) {
      const res = await update(alice.headers, body);
      expect(res.status, body.scope).toBe(400);
      expect(await res.json()).toEqual({ message: "unknown scope", code: "UNKNOWN_SCOPE" });
    }
    const res = await update(alice.headers, { scope: "all", subscribed: "no" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ message: "subscribed must be a boolean", code: "INVALID_INPUT" });
    expect(await countUnsubscribes()).toBe(0);
  });

  it("a suppressed address cannot resubscribe itself", async () => {
    const bob = await signUp("bob@example.com");
    expect(await ctx.auth.api.nudgeSuppress({ body: { email: "Bob@Example.com", reason: "bounce" } })).toEqual({
      suppressed: true,
    });
    const token = await signUnsubscribe(secret, bob.id, "welcome");
    // Suppression is checked first: a bad scope or a bad subscribed still gets this answer.
    for (const body of [
      { scope: "all", subscribed: true },
      { scope: "all", subscribed: false },
      { scope: "nope", subscribed: false },
      { scope: "all", subscribed: "no" },
    ]) {
      for (const who of [token, bob.headers]) {
        const r = await update(who, body);
        expect(r.status).toBe(403);
        expect(await r.json()).toEqual({ message: "this address is suppressed", code: "ADDRESS_SUPPRESSED" });
      }
    }
    expect(await prefs(token)).toMatchObject({ all: true, suppressed: true });
    expect(await createStore(ctx.adapter).listUnsubscribes(bob.id)).toEqual([
      { scope: "suppressed", reason: "bounce", createdAt: expect.any(Date) },
    ]);
  });

  it("nudgeSuppress on an unknown email returns suppressed false", async () => {
    const before = await countUnsubscribes();
    expect(await ctx.auth.api.nudgeSuppress({ body: { email: "ghost@example.com", reason: "complaint" } })).toEqual({
      suppressed: false,
    });
    expect(await countUnsubscribes()).toBe(before);
  });

  it("the server-only routes are not reachable over HTTP", async () => {
    const res = await ctx.auth.handler(
      new Request(url("/nudge/suppress"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "alice@example.com", reason: "x" }),
      }),
    );
    expect(res.status).toBe(404);
  });

  it("transactional and off sequences are not listed in preferences", async () => {
    const { sequences } = await prefs(alice.headers);
    expect(sequences.map((s: { id: string }) => s.id)).toEqual(["welcome"]);
    await createStore(ctx.adapter).setMode("paused", "dry_run", admin.id);
    expect((await prefs(alice.headers)).sequences).toEqual([
      { id: "welcome", label: "Welcome tips", subscribed: true },
      { id: "paused", label: "paused", description: "Turned off in the admin", subscribed: true },
    ]);
    await createStore(ctx.adapter).setMode("paused", "off", admin.id);
  });
});

describe("admin user record, admin unsubscribe and export", () => {
  it("admin user record and admin unsubscribe", async () => {
    const carol = await signUp("carol@example.com");
    const store = createStore(ctx.adapter);
    await store.upsertActivity(carol.id, "opened", new Date());
    await store.unsubscribe(carol.id, "welcome", "user");

    expect((await get("/nudge/admin/user?email=carol@example.com", new Headers())).status).toBe(401);
    const denied = await get("/nudge/admin/user?email=carol@example.com", alice.headers);
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ message: "forbidden", code: "FORBIDDEN" });
    expect((await post("/nudge/admin/unsubscribe", alice.headers, { userId: carol.id, scope: "all" })).status).toBe(
      403,
    );

    const byEmail = await ctx.auth.api.nudgeAdminUser({
      headers: admin.headers,
      query: { email: "carol@example.com" },
    });
    expect(byEmail.user).toEqual({
      id: carol.id,
      email: "carol@example.com",
      name: "carol@example.com",
      emailVerified: false,
      createdAt: expect.any(Date),
    });
    expect(byEmail.activity.map((a) => a.event).sort()).toEqual(["login", "opened"]);
    expect(byEmail.sends).toEqual([]);
    expect(byEmail.unsubscribes).toEqual([{ scope: "welcome", reason: "user", createdAt: expect.any(Date) }]);
    const byId = await ctx.auth.api.nudgeAdminUser({ headers: admin.headers, query: { userId: carol.id } });
    expect(byId.user.id).toBe(carol.id);

    for (const [q, status, error] of [
      ["", 400, "email or userId is required"],
      ["?email=nobody@example.com", 404, "user not found"],
    ] as const) {
      const res = await get(`/nudge/admin/user${q}`, admin.headers);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ message: error, code: expect.any(String) });
    }

    const set = (body: unknown) => post("/nudge/admin/unsubscribe", admin.headers, body);
    expect((await set({ userId: carol.id, scope: "suppressed", subscribed: false })).status).toBe(200);
    expect((await set({ userId: carol.id, scope: "welcome", subscribed: true })).status).toBe(200);
    expect(await store.listUnsubscribes(carol.id)).toEqual([
      { scope: "suppressed", reason: "admin", createdAt: expect.any(Date) },
    ]);
    const token = await signUnsubscribe(secret, carol.id, "welcome");
    expect((await update(token, { scope: "welcome", subscribed: false })).status).toBe(403);
    expect((await set({ userId: carol.id, scope: "suppressed", subscribed: true })).status).toBe(200);
    expect((await set({ userId: carol.id, scope: "all", subscribed: false, reason: "complaint" })).status).toBe(200);
    expect(await store.listUnsubscribes(carol.id)).toEqual([
      { scope: "all", reason: "complaint", createdAt: expect.any(Date) },
    ]);

    for (const [body, status, error] of [
      [{ userId: carol.id, scope: "nope", subscribed: false }, 400, "unknown scope"],
      [{ userId: carol.id, scope: "all", subscribed: 1 }, 400, "subscribed must be a boolean"],
      [{ userId: "ghost", scope: "all", subscribed: false }, 404, "user not found"],
    ] as const) {
      const res = await set(body);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ message: error, code: expect.any(String) });
    }
  });

  it("export returns every send", async () => {
    const dave = await signUp("dave@example.com");
    // More than one 500-row page, so the export must follow the keyset past the first batch.
    const N = 520;
    for (let i = 0; i < N; i++) {
      await ctx.adapter.create({
        model: "nudgeSend",
        data: {
          key: `dave-${String(i).padStart(4, "0")}`,
          userId: dave.id,
          sequence: "welcome",
          step: "1d",
          anchor: new Date(1_700_000_000_000 + i * 1000),
          mode: "dry_run",
          category: "marketing",
          status: "dry_run",
          retryable: true,
          to: "dave@example.com",
          subject: "s",
          attempts: 1,
          createdAt: new Date(1_700_000_000_000 + i * 1000),
        },
      });
    }
    const all = await ctx.auth.api.nudgeExportUser({ body: { userId: dave.id } });
    expect(all.sends).toHaveLength(N);
    expect(new Set(all.sends.map((s) => s.key)).size).toBe(N);
    expect(all.sends[0].key).toBe("dave-0519");
    const view = await ctx.auth.api.nudgeAdminUser({ headers: admin.headers, query: { userId: dave.id } });
    expect(view.sends).toHaveLength(100);
    // Newest first, in both.
    const times = (rows: { createdAt: Date }[]) => rows.map((r) => new Date(r.createdAt).getTime());
    expect(times(all.sends)).toEqual([...times(all.sends)].sort((a, b) => b - a));
    await expect(ctx.auth.api.nudgeExportUser({ body: { userId: "ghost" } })).rejects.toThrow();
  });
});
