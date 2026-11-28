import { getTestInstance } from "better-auth/test";
import { describe, expect, it } from "vitest";
import { on, sequence, step } from "../src/define";
import { escapeHtml } from "../src/index";
import { nudge } from "../src/plugin";
import { createStore } from "../src/store";
import type { NudgeOptions } from "../src/types";
import { makePgAuth } from "./helpers/pgAuth";

const options: NudgeOptions = {
  secret: "test-nudge-secret-test-nudge-secret",
  from: "test@example.com",
  send: async () => {},
  sequences: [
    sequence("a", {
      start: on("signup"),
      steps: [step("1d", { id: "1d", template: () => ({ subject: "s", text: "t" }) })],
    }),
  ],
};

describe("nudge plugin", () => {
  it("exports escapeHtml", () => {
    expect(escapeHtml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;",
    );
  });

  it("renamed tables work end to end on Postgres (one claim, one track)", async () => {
    const pg = await makePgAuth({
      ...options,
      schema: { nudgeSend: { modelName: "nudge_sends" }, nudgeActivity: { modelName: "nudge_activity" } },
    });
    try {
      const user = await pg.adapter.create<{ id: string }>({
        model: "user",
        data: { name: "r", email: "r@example.com", emailVerified: true, createdAt: new Date(), updatedAt: new Date() },
      });
      await pg.auth.api.nudgeTrack({ body: { userId: user.id, event: "search" } });
      const claimed = await createStore(pg.adapter).claimSend({
        key: `renamed:${user.id}`,
        userId: user.id,
        sequence: "a",
        step: "1d",
        anchor: new Date(),
        mode: "live",
        category: "marketing",
        status: "claimed",
        to: "r@example.com",
        subject: "",
      });
      expect(claimed).toBe("claimed");
      const count = async (table: string) =>
        (await pg.db.query<{ n: number }>(`select count(*)::int as n from "${table}"`)).rows[0].n;
      expect(await count("nudge_sends")).toBe(1);
      expect(await count("nudge_activity")).toBe(1);
      // A second instance keeps the default names: the shared schema object was not rewritten.
      expect((nudge(options).schema.nudgeSend as { modelName?: string }).modelName).toBeUndefined();
    } finally {
      await pg.close();
    }
  });

  it("has id nudge, keeps its options and validates sequences at construction", () => {
    const plugin = nudge(options);
    expect(plugin.id).toBe("nudge");
    expect(plugin.options).toBe(options);
    expect(() => nudge({ ...options, sequences: [{ ...options.sequences[0], id: "Bad:Id" }] })).toThrow(
      /invalid sequence id/,
    );
  });

  it("registers its four models on the memory adapter", async () => {
    const { auth } = await getTestInstance({ plugins: [nudge(options)] });
    const { adapter } = await auth.$context;
    const user = await adapter.findOne<{ id: string }>({
      model: "user",
      where: [{ field: "email", value: "test@test.com" }],
    });
    for (const model of ["nudgeActivity", "nudgeSend", "nudgeSetting", "nudgeUnsubscribe"]) {
      // The test user's sign-in has recorded one login.
      expect(await adapter.count({ model })).toBe(model === "nudgeActivity" ? 1 : 0);
    }
    expect(user).not.toBeNull();
  });
});
