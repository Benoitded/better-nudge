import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { on, sequence, step } from "../src/define";
import type { OutgoingEmail } from "../src/types";
import { makeAuth } from "./helpers/makeAuth";

const secret = "integration-secret-integration-secret-1";
const DAY = 86_400_000;
const send = vi.fn(async (_e: OutgoingEmail) => ({ id: "p1" }));

let ctx: Awaited<ReturnType<typeof makeAuth>>;

// Over HTTP the run route reads the real clock, so time travel moves the user's createdAt instead.
const setCreatedAt = (userId: string, daysAgo: number) =>
  ctx.adapter.update({
    model: "user",
    where: [{ field: "id", value: userId }],
    update: { createdAt: new Date(Date.now() - daysAgo * DAY - 3_600_000) },
  });
const run = () => ctx.auth.api.nudgeRun();

beforeAll(async () => {
  ctx = await makeAuth(
    {
      secret,
      from: "from@example.com",
      canReceive: () => true,
      send,
      sequences: [
        sequence("welcome", {
          start: on("signup"),
          stopWhen: on("search"),
          mode: "live",
          steps: [
            step("5d", { id: "5d", template: () => ({ subject: "Welcome", text: "hi" }) }),
            step("10d", { id: "10d", template: () => ({ subject: "Still there?", text: "hi" }) }),
          ],
        }),
      ],
    },
    { emailAndPassword: { enabled: true } },
  );
});
afterAll(() => ctx.close());

describe("welcome sequence end to end", () => {
  it("sends step 0, stops on search, and honours the one-click unsubscribe", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const { user } = await ctx.auth.api.signUpEmail({
      body: { email: "ada@example.com", password: "password-1234", name: "Ada" },
    });

    // Unverified addresses get no marketing email by default.
    await setCreatedAt(user.id, 5);
    await run();
    expect(send).not.toHaveBeenCalled();
    await ctx.adapter.update({
      model: "user",
      where: [{ field: "id", value: user.id }],
      update: { emailVerified: true },
    });
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    const email = send.mock.calls[0][0];
    expect(email.to).toBe("ada@example.com");
    expect(email.subject).toBe("Welcome");
    expect(email.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    const unsubscribeUrl = email.headers?.["List-Unsubscribe"]?.slice(1, -1) as string;
    expect(unsubscribeUrl).toContain("/api/auth/nudge/unsubscribe?t=");

    await ctx.auth.api.nudgeTrack({ body: { userId: user.id, event: "search" } });
    await setCreatedAt(user.id, 10);
    const report = await run();
    expect(report.perSequence.welcome).toEqual({ sent: 0, dryRun: 0, failed: 0, skipped: { stopped: 1 } });
    expect(send).toHaveBeenCalledTimes(1);

    const res = await ctx.auth.handler(
      new Request(unsubscribeUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: "List-Unsubscribe=One-Click",
      }),
    );
    expect(res.status).toBe(200);
    const { createStore } = await import("../src/store");
    expect(await createStore(ctx.adapter).isUnsubscribed(user.id, "welcome")).toBe(true);
  });
});
