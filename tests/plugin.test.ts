import { getTestInstance } from "better-auth/test";
import { describe, expect, it } from "vitest";
import { on, sequence, step } from "../src/define";
import { nudge } from "../src/plugin";
import type { NudgeOptions } from "../src/types";

const options: NudgeOptions = {
  secret: "s",
  from: "test@example.com",
  send: async () => {},
  sequences: [
    sequence("a", { start: on("signup"), steps: [step("1d", { template: () => ({ subject: "s", text: "t" }) })] }),
  ],
};

describe("nudge plugin", () => {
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
