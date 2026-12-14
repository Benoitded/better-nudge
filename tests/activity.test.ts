import { afterAll, describe, expect, it, vi } from "vitest";
import { track } from "../src/activity";
import { on, sequence, step } from "../src/define";
import { createStore } from "../src/store";
import type { NudgeOptions } from "../src/types";
import { makeAuth } from "./helpers/makeAuth";

const options: NudgeOptions = {
  clientEvents: ["viewed", "search"],
  secret: "test-nudge-secret-test-nudge-secret",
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

const appHook = vi.fn();
const h = await makeAuth(options, {
  emailAndPassword: { enabled: true },
  databaseHooks: { session: { create: { after: appHook } } },
});
afterAll(() => h.close());
const store = createStore(h.adapter);

async function signUp(email: string) {
  const r = await h.auth.api.signUpEmail({ body: { email, password: "password1234", name: "N" } });
  return r.user.id;
}

describe("activity recording", () => {
  it("nudgeTrack stores lastData", async () => {
    const id = await signUp("a@example.com");
    await h.auth.api.nudgeTrack({ body: { userId: id, event: "search", data: { city: "Suresnes" } } });
    const row = await store.getActivity(id, "search");
    expect(row?.count).toBe(1);
    expect(row?.lastData).toEqual({ city: "Suresnes" });
  });

  it("nudgeTrack and nudgeBackfill are not reachable over HTTP", async () => {
    for (const path of ["/nudge/track/server", "/nudge/backfill", "/nudge/track-server"]) {
      const res = await h.auth.handler(
        new Request(`http://localhost:3000/api/auth${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "u", event: "search" }),
        }),
      );
      expect(res.status).toBe(404);
    }
  });

  it("nudgeTrackSelf without session returns 401", async () => {
    const res = await h.auth.handler(
      new Request("http://localhost:3000/api/auth/nudge/track", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "search" }),
      }),
    );
    expect(res.status).toBe(401);
  });

  it("nudgeTrackSelf records for the session user and refuses reserved events", async () => {
    await signUp("self@example.com");
    const { headers, response } = await h.auth.api.signInEmail({
      body: { email: "self@example.com", password: "password1234" },
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const post = (event: string, data?: unknown) =>
      h.auth.handler(
        new Request("http://localhost:3000/api/auth/nudge/track", {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ event, data }),
        }),
      );
    expect((await post("viewed")).status).toBe(200);
    expect((await store.getActivity(response.user.id, "viewed"))?.count).toBe(1);
    expect((await post("login")).status).toBe(400);
    const badName = await post("Bad:Name");
    expect(badName.status).toBe(400);
    expect(await badName.json()).toEqual({ message: expect.any(String), code: "INVALID_INPUT" });
    const outside = await post("purchase");
    expect(outside.status).toBe(403);
    expect(await outside.json()).toEqual({ message: "event not allowed from the client", code: "EVENT_NOT_ALLOWED" });
    const big = await post("search", { blob: "x".repeat(5000) });
    expect(big.status).toBe(400);
    expect(await big.json()).toEqual({ message: "data too large (max 4 KB)", code: "DATA_TOO_LARGE" });

    // A database error is a 500 that does not leak the driver's message.
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const orig = h.adapter.incrementOne;
    h.adapter.incrementOne = async () => {
      throw new Error("relation nudgeActivity: secret-db-detail");
    };
    try {
      const res = await post("viewed");
      expect(res.status).toBe(500);
      expect(await res.text()).not.toContain("secret-db-detail");
    } finally {
      h.adapter.incrementOne = orig;
      spy.mockRestore();
    }
  });

  it("nudgeBackfill writes rows from ISO dates", async () => {
    const id = await signUp("b@example.com");
    const iso = "2026-01-01T00:00:00.000Z";
    const out = await h.auth.api.nudgeBackfill({
      body: { event: "old", rows: [{ userId: id, firstAt: iso, lastAt: iso }] },
    });
    expect(out.written).toBe(1);
    expect((await store.getActivity(id, "old"))?.firstAt).toEqual(new Date(iso));
    await expect(
      h.auth.api.nudgeBackfill({ body: { event: "Bad:Name", rows: [{ userId: id, firstAt: iso, lastAt: iso }] } }),
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it("signing in records a login activity and the app's own hook still runs", async () => {
    const id = await signUp("c@example.com");
    appHook.mockClear();
    await h.auth.api.signInEmail({ body: { email: "c@example.com", password: "password1234" } });
    expect((await store.getActivity(id, "login"))?.count).toBeGreaterThanOrEqual(1);
    expect(appHook).toHaveBeenCalled();
  });

  it("verifying email records email_verified once", async () => {
    const id = await signUp("d@example.com");
    const { internalAdapter } = await h.auth.$context;
    expect(await store.getActivity(id, "email_verified")).toBeNull();
    await internalAdapter.updateUser(id, { emailVerified: true });
    await internalAdapter.updateUser(id, { name: "Other", emailVerified: true });
    expect((await store.getActivity(id, "email_verified"))?.count).toBe(1);
  });

  it("a user verified before install who updates their name gets no email_verified activity", async () => {
    const user = await h.adapter.create<{ id: string }>({
      model: "user",
      data: {
        name: "V",
        email: "verified@example.com",
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    });
    const { internalAdapter } = await h.auth.$context;
    await internalAdapter.updateUser(user.id, { name: "Renamed" });
    expect(await store.getActivity(user.id, "email_verified")).toBeNull();
  });

  it("track refuses signup and invalid names", async () => {
    await expect(track(store, "u", "signup")).rejects.toThrow("signup is recorded from user.createdAt");
    await expect(track(store, "u", "Bad:Name")).rejects.toThrow(/invalid event name/);
  });

  it("a failing track in a hook is logged and does not fail the sign-in", async () => {
    const id = await signUp("e@example.com");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const orig = h.adapter.incrementOne;
    h.adapter.incrementOne = async () => {
      throw new Error("db down");
    };
    try {
      const r = await h.auth.api.signInEmail({ body: { email: "e@example.com", password: "password1234" } });
      expect(r.user.id).toBe(id);
      expect(spy).toHaveBeenCalledWith(expect.stringContaining("[better-nudge]"), expect.any(Error));
    } finally {
      h.adapter.incrementOne = orig;
      spy.mockRestore();
    }
  });
});
