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
  });
});
