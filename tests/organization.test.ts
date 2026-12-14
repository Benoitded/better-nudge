import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { organization } from "better-auth/plugins";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { last, on, sequence, step, ValidationError } from "../src/define";
import { resolveOptions, sendKey } from "../src/engine/evaluate";
import { planNudges, runNudges } from "../src/engine/run";
import { nudge } from "../src/plugin";
import { createStore } from "../src/store";
import type { NudgeOptions, OutgoingEmail, SequenceDef, Template, TemplateContext } from "../src/types";
import { makeAuth } from "./helpers/makeAuth";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// The activity the hooks record is stamped with the real clock: runs happen a little after it.
const NOW = new Date(Date.now() + HOUR);
const ANCHOR = new Date(NOW.getTime() - 3 * DAY);

const base: NudgeOptions = {
  secret: "test-nudge-secret-test-nudge-secret",
  from: "test@example.com",
  send: async () => {},
  canReceive: () => true,
  sequences: [],
};
const h = await makeAuth(base, {
  emailAndPassword: { enabled: true },
  plugins: [nudge(base), organization()],
});
afterAll(() => h.close());
const store = createStore(h.adapter);
const api = h.auth.api as unknown as Record<string, (args: unknown) => Promise<Record<string, unknown>>>;

let n = 0;
/** A verified user and the headers of their session. */
async function signUp() {
  n++;
  const res = (await api.signUpEmail({
    body: { email: `o${n}@example.com`, password: "password-1234", name: `o${n}` },
    returnHeaders: true,
  })) as unknown as { headers: Headers; response: { user: { id: string; email: string } } };
  const { id, email } = res.response.user;
  await h.adapter.update({ model: "user", where: [{ field: "id", value: id }], update: { emailVerified: true } });
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  return { id, email, headers: new Headers({ cookie, origin: "http://localhost:3000" }) };
}

/** An organization owned by a new user, created ANCHOR, with extra members by role. */
async function makeOrg(roles: string[] = []) {
  const owner = await signUp();
  const org = (await api.createOrganization({
    body: { name: `Org ${n}`, slug: `org-${n}` },
    headers: owner.headers,
  })) as { id: string; name: string };
  await h.adapter.update({
    model: "organization",
    where: [{ field: "id", value: org.id }],
    update: { createdAt: ANCHOR },
  });
  const members = [];
  for (const role of roles) {
    const m = await signUp();
    await api.addMember({ body: { userId: m.id, role, organizationId: org.id } });
    members.push(m);
  }
  return { org, owner, members };
}

const tpl: Template = ({ organization }) => ({ subject: `About ${organization?.name}`, text: "Body" });

/** A one-step organization sequence on organization.created (due at NOW), live. */
function orgSeq(id: string, o: Partial<Parameters<typeof sequence>[1]> = {}): SequenceDef {
  return sequence(id, {
    scope: "organization",
    start: on("organization.created"),
    steps: [step("3d", { id: "3d", template: tpl })],
    mode: "live",
    ...o,
  } as Parameters<typeof sequence>[1]);
}

const sent = () => vi.fn(async (_e: OutgoingEmail) => ({ id: "re_1" }));
function run(sequences: SequenceDef[], send: NudgeOptions["send"], extra: Partial<NudgeOptions> = {}) {
  const opts = resolveOptions({ ...base, send, sequences, ...extra }, "http://localhost:3000");
  return runNudges(store, { ...opts, basePath: "/api/auth" }, NOW);
}
/** The recipients of this run's emails about one organization (other tests' organizations share the table). */
const toOf = (send: ReturnType<typeof sent>, name: string) =>
  send.mock.calls
    .map(([e]) => e)
    .filter((e) => e.subject === `About ${name}`)
    .map((e) => e.to)
    .sort();

let info: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  info.mockRestore();
  error.mockRestore();
});

describe("organization sequences", () => {
  it("emails the owner only by default, with the organization in the template and in the key", async () => {
    const { org, owner, members } = await makeOrg(["admin", "member"]);
    const send = sent();
    const template = vi.fn(tpl);
    const seq = orgSeq("org-owner", { steps: [step("3d", { id: "3d", template })] });
    await run([seq], send);
    expect(toOf(send, org.name)).toEqual([owner.email]);
    const ctx = template.mock.calls.find(([c]) => c.organization?.id === org.id)?.[0] as TemplateContext;
    expect(ctx.user.id).toBe(owner.id);
    expect(ctx.organization).toMatchObject({ id: org.id, name: org.name });
    const key = sendKey("live", "org-owner", "3d", owner.id, ANCHOR, org.id);
    expect(key).toBe(`live:org-owner:3d:${org.id}:${owner.id}:${Math.floor(ANCHOR.getTime() / 1000)}`);
    expect(await store.findSend(key)).toMatchObject({ status: "sent", organizationId: org.id, userId: owner.id });
    expect(members).toHaveLength(2);
  });

  it("recipients owner and admin: both get one email, a plain member none; a role among several counts", async () => {
    const { org, owner, members } = await makeOrg(["admin", "member", "member,admin"]);
    const send = sent();
    await run([orgSeq("org-admins", { recipients: ["owner", "admin"] })], send);
    expect(toOf(send, org.name)).toEqual([owner.email, members[0].email, members[2].email].sort());
  });

  it("recipients as a function gets the organization and its members", async () => {
    const { org, members } = await makeOrg(["member"]);
    const send = sent();
    const recipients = vi.fn((_o: unknown, ms: Array<{ userId: string; role: string }>) =>
      ms.filter((m) => m.role === "member").map((m) => m.userId),
    );
    await run([orgSeq("org-fn", { recipients })], send);
    expect(toOf(send, org.name)).toEqual([members[0].email]);
  });

  it("stops once someone is invited: the invitation is recorded through the organization plugin", async () => {
    const { org, owner } = await makeOrg();
    await api.createInvitation({
      body: { email: "guest@example.com", role: "member", organizationId: org.id },
      headers: owner.headers,
    });
    expect(await store.getActivity({ organizationId: org.id }, "member.invited")).toMatchObject({ count: 1 });
    const send = sent();
    const report = await run([orgSeq("org-invite", { stopWhen: on("member.invited") })], send);
    expect(toOf(send, org.name)).toEqual([]);
    expect(report.perSequence["org-invite"].skipped.stopped).toBeGreaterThanOrEqual(1);
  });

  it("records member.added (addMember) and member.removed (removeMember) for the organization", async () => {
    const { org, owner, members } = await makeOrg(["member"]);
    expect(await store.getActivity({ organizationId: org.id }, "member.added")).toMatchObject({ count: 1 });
    await api.removeMember({
      body: { memberIdOrEmail: members[0].email, organizationId: org.id },
      headers: owner.headers,
    });
    expect(await store.getActivity({ organizationId: org.id }, "member.removed")).toMatchObject({ count: 1 });
    // Organization events are never written on a person.
    expect(await store.getActivity(owner.id, "member.added")).toBeNull();
  });

  it("two overlapping runs send each recipient one email; a later run finds them already sent", async () => {
    const { org, owner, members } = await makeOrg(["admin"]);
    const send = sent();
    const seq = orgSeq("org-overlap", { recipients: ["owner", "admin"] });
    const reports = await Promise.all([run([seq], send), run([seq], send)]);
    expect(reports.filter((r) => r.locked)).toHaveLength(1);
    expect(toOf(send, org.name)).toEqual([owner.email, members[0].email].sort());
    const again = await run([seq], send);
    expect(toOf(send, org.name)).toHaveLength(2);
    expect(again.perSequence["org-overlap"].skipped.already_sent).toBeGreaterThanOrEqual(2);
  });

  it("one owner of two organizations gets one email for each", async () => {
    const a = await makeOrg();
    const b = (await api.createOrganization({
      body: { name: `Second ${n}`, slug: `second-${n}` },
      headers: a.owner.headers,
    })) as { id: string; name: string };
    await h.adapter.update({
      model: "organization",
      where: [{ field: "id", value: b.id }],
      update: { createdAt: ANCHOR },
    });
    const send = sent();
    // Two emails to one person on one day: the default daily budget of 1 would hold the second back.
    await run([orgSeq("org-two")], send, { dailyBudget: 2 });
    expect(toOf(send, a.org.name)).toEqual([a.owner.email]);
    expect(toOf(send, b.name)).toEqual([a.owner.email]);
  });

  it("an organization deleted before or during the run gets nothing and nothing crashes", async () => {
    // Deleted before: its activity anchor is still there (deleted outside the plugin's hook), no organization.
    const before = await makeOrg();
    await store.upsertActivity({ organizationId: before.org.id }, "project.created", ANCHOR);
    await h.adapter.delete({ model: "organization", where: [{ field: "id", value: before.org.id }] });
    const seq = orgSeq("org-gone", { start: last("project.created") });
    const send = sent();
    const report = await run([seq], send);
    expect(send).not.toHaveBeenCalled();
    expect(report.perSequence["org-gone"]).toMatchObject({ sent: 0, failed: 0, skipped: { no_recipient: 1 } });
    expect(report.perSequence["org-gone"].error).toBeUndefined();

    // Deleted during: after the batch read (here from canReceive), so the re-check before sending catches it.
    const during = await makeOrg();
    const send2 = sent();
    const canReceive = vi.fn(async () => {
      await h.adapter.delete({ model: "organization", where: [{ field: "id", value: during.org.id }] });
      return true;
    });
    const r2 = await run([orgSeq("org-gone-mid")], send2, { canReceive });
    expect(toOf(send2, during.org.name)).toEqual([]);
    expect(r2.perSequence["org-gone-mid"].skipped.no_recipient).toBeGreaterThanOrEqual(1);
  });

  it("deleting an organization through the plugin deletes its activity", async () => {
    const { org, owner } = await makeOrg(["member"]);
    await api.deleteOrganization({ body: { organizationId: org.id }, headers: owner.headers });
    expect(await store.getActivity({ organizationId: org.id }, "member.added")).toBeNull();
  });

  it("a recipient who left the organization, before or during the run, is not sent to", async () => {
    const { org, owner, members } = await makeOrg(["admin", "admin"]);
    await h.adapter.delete({ model: "member", where: [{ field: "userId", value: members[0].id }] });
    const send = sent();
    // canReceive runs after the batch read and before the re-check of the same row.
    const canReceive = vi.fn(async (user: { id: string }) => {
      if (user.id === members[1].id)
        await h.adapter.delete({ model: "member", where: [{ field: "userId", value: members[1].id }] });
      return true;
    });
    await run([orgSeq("org-left", { recipients: ["owner", "admin"] })], send, { canReceive });
    // The second admin was read in the batch, then left before their re-check.
    expect(toOf(send, org.name)).toEqual([owner.email]);
  });

  it("unsubscribes, the daily budget and verification apply per recipient", async () => {
    const { org, owner, members } = await makeOrg(["admin", "admin"]);
    await store.unsubscribe(members[0].id, "org-per-recipient");
    await h.adapter.update({
      model: "user",
      where: [{ field: "id", value: members[1].id }],
      update: { emailVerified: false },
    });
    const send = sent();
    await run([orgSeq("org-per-recipient", { recipients: ["owner", "admin"] })], send);
    expect(toOf(send, org.name)).toEqual([owner.email]);
  });

  it("candidates() rows carry organizationId; a row without one is skipped error", async () => {
    const { org, owner } = await makeOrg();
    const send = sent();
    const seq = orgSeq("org-cand", {
      start: undefined,
      candidates: async () => [
        { organizationId: org.id, anchor: ANCHOR },
        { organizationId: "", anchor: ANCHOR },
      ],
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const report = await run([seq], send);
    warn.mockRestore();
    expect(toOf(send, org.name)).toEqual([owner.email]);
    expect(report.perSequence["org-cand"].skipped.error).toBe(1);
  });

  it("the plan names the organization next to the recipient", async () => {
    const { org, owner } = await makeOrg();
    const opts = resolveOptions({ ...base, sequences: [orgSeq("org-plan")] }, "http://localhost:3000");
    const plan = await planNudges(store, opts, NOW);
    expect(plan.rows.find((r) => r.organizationId === org.id)).toMatchObject({
      userId: owner.id,
      email: owner.email,
      organizationName: org.name,
    });
  });

  it("tracks an organization event from the server, and from the browser only for a member", async () => {
    const { org, owner } = await makeOrg();
    await api.nudgeTrack({ body: { organizationId: org.id, event: "project.created" } });
    expect(await store.getActivity({ organizationId: org.id }, "project.created")).toMatchObject({ count: 1 });
    await expect(api.nudgeTrack({ body: { organizationId: org.id, event: "login" } })).rejects.toMatchObject({
      body: { message: "login is a person event" },
    });
    await expect(api.nudgeTrack({ body: { userId: owner.id, event: "member.added" } })).rejects.toMatchObject({
      body: { message: "member.added is an organization event" },
    });

    const browser = await makeAuth(
      { ...base, clientEvents: ["project.created"] },
      {
        emailAndPassword: { enabled: true },
        plugins: [nudge({ ...base, clientEvents: ["project.created"] }), organization()],
      },
    );
    try {
      const b = browser.auth.api as unknown as typeof api;
      const signIn = async (email: string) => {
        const res = (await b.signUpEmail({
          body: { email, password: "password-1234", name: email },
          returnHeaders: true,
        })) as unknown as { headers: Headers };
        return new Headers({
          cookie: res.headers
            .getSetCookie()
            .map((c) => c.split(";")[0])
            .join("; "),
          origin: "http://localhost:3000",
        });
      };
      const memberH = await signIn("m@example.com");
      const outsiderH = await signIn("x@example.com");
      const o = (await b.createOrganization({ body: { name: "B", slug: "b" }, headers: memberH })) as { id: string };
      const post = (headers: Headers) =>
        browser.auth.handler(
          new Request("http://localhost:3000/api/auth/nudge/track", {
            method: "POST",
            headers: { ...Object.fromEntries(headers), "content-type": "application/json" },
            body: JSON.stringify({ event: "project.created", organizationId: o.id }),
          }),
        );
      expect((await post(memberH)).status).toBe(200);
      const refused = await post(outsiderH);
      expect(refused.status).toBe(403);
      expect(await refused.json()).toMatchObject({ code: "NOT_A_MEMBER" });
      const bs = createStore(browser.adapter);
      expect(await bs.getActivity({ organizationId: o.id }, "project.created")).toMatchObject({ count: 1 });
    } finally {
      await browser.close();
    }
  });
});

describe("organization sequences: validation", () => {
  const s = (o: Record<string, unknown>) => () =>
    nudge({ ...base, sequences: [sequence("x", { steps: [step("1d", { id: "a", template: tpl })], ...o } as never)] });

  it("refuses person events in an organization sequence and the reverse, and recipients without scope", () => {
    expect(s({ scope: "organization", start: on("signup") })).toThrow(ValidationError);
    expect(s({ scope: "organization", start: on("x"), stopWhen: on("login") })).toThrow("login is a person event");
    expect(s({ start: on("organization.created") })).toThrow('set scope "organization"');
    expect(s({ start: on("x"), recipients: ["owner"] })).toThrow('recipients needs scope "organization"');
    expect(s({ scope: "organization", start: on("x"), recipients: [] })).toThrow("non-empty list");
    expect(s({ scope: "organization", start: last("organization.created") })).toThrow("only be used with on()");
    expect(() => nudge({ ...base, clientEvents: ["member.invited"] })).toThrow(ValidationError);
  });

  it("an organization sequence without Better Auth's organization plugin turns the plugin off, not auth", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const auth = betterAuth({
      secret: "test-secret-test-secret-test-secret",
      baseURL: "http://localhost:3000",
      database: memoryAdapter({}),
      plugins: [nudge({ ...base, sequences: [orgSeq("no-plugin")] })],
    });
    await auth.$context;
    expect(String(error.mock.calls[0][0])).toContain("need Better Auth's organization plugin");
    await expect(auth.api.nudgeRun()).rejects.toMatchObject({ body: { code: "NUDGE_DISABLED" } });
    error.mockRestore();
  });
});
