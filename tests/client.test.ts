import { createAuthClient } from "better-auth/client";
import { describe, expect, expectTypeOf, it } from "vitest";
import { nudgeClient } from "../src/client";

describe("nudgeClient", () => {
  const client = createAuthClient({ baseURL: "http://localhost:3000", plugins: [nudgeClient()] });

  it("is the nudge plugin and forces GET on the admin reads", () => {
    const plugin = nudgeClient();
    expect(plugin.id).toBe("nudge");
    expect(plugin.pathMethods).toMatchObject({
      "/nudge/admin/sequences": "GET",
      "/nudge/admin/plan": "GET",
      "/nudge/admin/sends": "GET",
      "/nudge/admin/user": "GET",
      "/nudge/preferences": "GET",
    });
  });

  // Enforced by `pnpm typecheck` (tsc covers tests/), not by vitest.
  it("exposes the routes as typed methods", () => {
    expectTypeOf(client.nudge.track).toBeFunction();
    expectTypeOf(client.nudge.admin.plan).toBeFunction();
    expectTypeOf(client.nudge.admin.sequences).toBeFunction();
    expectTypeOf(client.nudge.admin.mode).toBeFunction();
    expectTypeOf(client.nudge.admin.sends).toBeFunction();
    expectTypeOf(client.nudge.admin.preview).toBeFunction();
    expectTypeOf(client.nudge.admin.testSend).toBeFunction();
    expectTypeOf(client.nudge.track).parameter(0).toHaveProperty("event");
    expectTypeOf(client.nudge.preferences).toBeFunction();
    expectTypeOf(client.nudge.preferences.update).toBeFunction();
    expectTypeOf(client.nudge.preferences.update).parameter(0).toHaveProperty("subscribed");
    expectTypeOf(client.nudge.admin.user).toBeFunction();
    expectTypeOf(client.nudge.admin.unsubscribe).parameter(0).toHaveProperty("scope");
    // The email token rides in the query, on both calls (typed only, never sent).
    const _read = () => client.nudge.preferences({ query: { t: "token" } });
    const _write = () =>
      client.nudge.preferences.update({ scope: "all", subscribed: false }, { query: { t: "token" } });
    expectTypeOf(_read).toBeFunction();
    expectTypeOf(_write).toBeFunction();
    // The server-only routes stay off the client.
    expectTypeOf(client.nudge).not.toHaveProperty("suppress");
    expectTypeOf(client.nudge).not.toHaveProperty("exportUser");
  });
});
