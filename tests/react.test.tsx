// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { createAuthClient } from "better-auth/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nudgeClient } from "../src/client";
import {
  defaultLabels,
  frLabels,
  NudgeAdmin,
  type NudgeAdminClient,
  NudgeClientError,
  NudgeEmailPreview,
  NudgePerson,
  NudgePlan,
  NudgePreferences,
  type NudgePreferencesClient,
  NudgeSends,
  type NudgeSendsFilters,
  NudgeSequences,
  useNudgeEmailPreview,
  useNudgePerson,
  useNudgePlan,
  useNudgePreferences,
  useNudgeSends,
  useNudgeSequences,
} from "../src/react";
import { ago, delayLabel } from "../src/react/shared";

const NOW = new Date("2026-11-28T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const ok = <T,>(data: T) => Promise.resolve({ data, error: null });

const sequences = [
  {
    id: "welcome",
    label: "Welcome series",
    description: "Day 5 to 10",
    mode: "dry_run" as const,
    source: "config" as const,
    steps: [
      { id: "5d", after: "5d" as const, category: "marketing" as const },
      { id: "10d", after: "10d" as const, category: "transactional" as const },
    ],
    counts: { sent7d: 12, sent30d: 40, dryRun7d: 3, failed7d: 1 },
  },
  {
    id: "paused_search",
    mode: "off" as const,
    source: "admin" as const,
    steps: [{ id: "48h", after: "48h" as const, category: "marketing" as const }],
    counts: { sent7d: 0, sent30d: 0, dryRun7d: 0, failed7d: 0 },
  },
];

const planRow = (over: Record<string, unknown>) => ({
  sequence: "welcome",
  mode: "live",
  step: "5d",
  userId: "u1",
  email: "ada@example.com",
  anchor: hoursAgo(130),
  dueAt: hoursAgo(10),
  skip: null,
  ...over,
});

const sendRow = (over: Record<string, unknown>) => ({
  id: "s1",
  key: "live:welcome:5d:u1:1",
  userId: "u1",
  sequence: "welcome",
  step: "5d",
  anchor: hoursAgo(200),
  mode: "live",
  category: "marketing",
  status: "sent",
  retryable: false,
  to: "ada@example.com",
  subject: "Welcome",
  error: null,
  attempts: 1,
  createdAt: hoursAgo(2),
  sentAt: hoursAgo(2),
  ...over,
});

function fakeClient(over: Record<string, ReturnType<typeof vi.fn>> = {}) {
  const admin = {
    sequences: vi.fn(() => ok({ sequences })),
    mode: vi.fn(() => ok({ ok: true as const })),
    plan: vi.fn(() => ok({ rows: [], counts: {}, truncated: false, errors: {} })),
    sends: vi.fn(() => ok({ rows: [], total: 0 })),
    preview: vi.fn(() => ok({ subject: "Welcome aboard", html: "<p>Hi Ada</p>", text: "Hi Ada" })),
    testSend: vi.fn(() => ok({ ok: true as const, id: "e1" })),
    ...over,
  };
  return { nudge: { admin } } as unknown as NudgeAdminClient & { nudge: { admin: typeof admin } };
}

/** The pressed option of a mode group, by its label. */
const modeOf = (group: HTMLElement) =>
  within(group)
    .getAllByRole("button")
    .find((b) => b.getAttribute("aria-pressed") === "true")?.textContent;
const modeButton = (group: HTMLElement, name: string) => within(group).getByRole("button", { name });

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("NudgeAdmin", () => {
  // Enforced by `pnpm typecheck`: the hand-written NudgeAdminClient must keep fitting the inferred client.
  it("accepts the real Better Auth client", () => {
    const real: NudgeAdminClient = createAuthClient({ baseURL: "http://localhost:3000", plugins: [nudgeClient()] });
    expect(typeof real.nudge.admin.sequences).toBe("function");
  });

  it("renders sequences with their name, mode and steps", async () => {
    render(<NudgeAdmin client={fakeClient()} now={NOW} />);
    expect(modeOf(await screen.findByLabelText("Mode: welcome"))).toBe("Dry run");
    expect(modeOf(screen.getByLabelText("Mode: paused_search"))).toBe("Off");
    expect(screen.getByText("Welcome series")).toBeTruthy();
    expect(screen.getByText("Day 5 to 10")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Day 5\s*5d$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Day 10\s*10d\s*Transactional$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Day 2\s*48h$/ })).toBeTruthy();
  });

  it("choosing live asks for inline confirmation before calling setMode", async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    fireEvent.click(modeButton(await screen.findByLabelText("Mode: welcome"), "Live"));
    expect(screen.getByText("Go live? Real emails will be sent.")).toBeTruthy();
    expect(modeOf(screen.getByLabelText("Mode: welcome"))).toBe("Dry run");
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Go live? Real emails will be sent.")).toBeNull();
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();

    fireEvent.click(modeButton(screen.getByLabelText("Mode: welcome"), "Live"));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(client.nudge.admin.mode).toHaveBeenCalledWith({ sequence: "welcome", mode: "live" });
    await vi.waitFor(() => expect(modeOf(screen.getByLabelText("Mode: welcome"))).toBe("Live"));
  });

  it("the mode changes only on a click, Space or Enter: arrow keys and the current mode change nothing", async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    const group = await screen.findByLabelText("Mode: welcome");
    for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]) {
      fireEvent.keyDown(modeButton(group, "Dry run"), { key });
      fireEvent.keyDown(modeButton(group, "Off"), { key });
    }
    fireEvent.click(modeButton(group, "Dry run"));
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();
    expect(screen.queryByText("Go live? Real emails will be sent.")).toBeNull();
    // Buttons: the browser turns Space and Enter into a click.
    expect(modeButton(group, "Off").tagName).toBe("BUTTON");
    expect(modeButton(group, "Off").getAttribute("type")).toBe("button");
    expect(group.tagName).toBe("FIELDSET");
  });

  it("choosing off calls setMode without confirmation", async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    fireEvent.click(modeButton(await screen.findByLabelText("Mode: welcome"), "Off"));
    expect(client.nudge.admin.mode).toHaveBeenCalledWith({ sequence: "welcome", mode: "off" });
    await vi.waitFor(() => expect(modeOf(screen.getByLabelText("Mode: welcome"))).toBe("Off"));
  });

  it("clicking a step renders the preview in a script-free iframe sized to the email, and the subject", async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: /^Day 5/ }));
    expect(await screen.findByText("Welcome aboard")).toBeTruthy();
    const frame = screen.getByTitle("Email preview") as HTMLIFrameElement;
    // Same origin only so its height can be read: no scripts, forms or navigation.
    expect(frame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frame.getAttribute("srcdoc")).toBe("<p>Hi Ada</p>");
    const fakeDoc = (height: number) =>
      Object.defineProperty(frame, "contentDocument", {
        configurable: true,
        value: { documentElement: { scrollHeight: height } },
      });
    fakeDoc(530);
    fireEvent.load(frame);
    await waitFor(() => expect(frame.style.height).toBe("530px"));
    fakeDoc(5000);
    fireEvent.load(frame);
    await waitFor(() => expect(frame.style.height).toBe("800px"));
    expect(client.nudge.admin.preview).toHaveBeenCalledWith({ sequence: "welcome", step: "5d" });

    fireEvent.click(screen.getByRole("button", { name: "Send me a test" }));
    expect(await screen.findByText("Test sent")).toBeTruthy();
    expect(client.nudge.admin.testSend).toHaveBeenCalledWith({ sequence: "welcome", step: "5d" });
  });

  it("plan tab shows the counts per sequence, the rows due, dry-run rows and the truncation note", async () => {
    const client = fakeClient({
      plan: vi.fn(() =>
        ok({
          rows: [
            planRow({ email: "ada@example.com", dueAt: hoursAgo(3) }),
            planRow({ email: "bob@example.com", userId: "u2", mode: "dry_run" }),
          ],
          counts: { welcome: { due: 2, unsubscribed: 4 }, paused_search: {}, broken: {} },
          truncated: true,
          errors: { broken: "crm down" },
        }),
      ),
    });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="plan" />);
    const ada = (await screen.findByText("ada@example.com")).closest("tr") as HTMLElement;
    expect(within(ada).getByText("3 hours ago")).toBeTruthy();
    expect(within(ada).getByText("Will send")).toBeTruthy();
    const bob = screen.getByText("bob@example.com").closest("tr") as HTMLElement;
    expect(within(bob).getByText("Dry run")).toBeTruthy();
    // One column per reason some sequence has, the same in every row; names replace ids once the sequences load.
    const summary = screen.getAllByRole("table")[0];
    expect(
      within(summary)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["Sequence", "Due", "Unsubscribed"]);
    const welcome = (await within(summary).findByText("Welcome series")).closest("tr") as HTMLElement;
    expect(
      within(welcome)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["2", "4"]);
    const paused = within(summary).getByText("paused_search").closest("tr") as HTMLElement;
    expect(
      within(paused)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["0", "0"]);
    expect(screen.getByRole("alert").textContent).toBe("crm down");
    expect(screen.getByText("Showing the first 500 emails due.")).toBeTruthy();
  });

  it("stuck sends are labelled", async () => {
    const client = fakeClient({
      sends: vi.fn(() =>
        ok({
          rows: [
            sendRow({ id: "a", to: "old@example.com", status: "claimed", stuck: true, createdAt: hoursAgo(2) }),
            sendRow({ id: "b", to: "new@example.com", status: "claimed", stuck: false, createdAt: hoursAgo(0.5) }),
            sendRow({ id: "c", to: "bad@example.com", status: "failed", error: "provider said no" }),
          ],
          total: 3,
        }),
      ),
    });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="sends" />);
    const old = (await screen.findByText("old@example.com")).closest("tr") as HTMLElement;
    expect(within(old).getByText("Stuck")).toBeTruthy();
    const fresh = screen.getByText("new@example.com").closest("tr") as HTMLElement;
    expect(within(fresh).getByText("Sending")).toBeTruthy();
    const bad = screen.getByText("bad@example.com").closest("tr") as HTMLElement;
    expect(within(bad).getByTitle("provider said no")).toBeTruthy();
    expect(client.nudge.admin.sends).toHaveBeenCalledWith({ query: { offset: "0", limit: "50" } });
  });

  it("sends tab filters by status and pages by 50", async () => {
    const client = fakeClient({ sends: vi.fn(() => ok({ rows: [sendRow({})], total: 120 })) });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="sends" />);
    expect(await screen.findByText("1-50 of 120")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("51-100 of 120")).toBeTruthy();
    expect(client.nudge.admin.sends).toHaveBeenLastCalledWith({ query: { offset: "50", limit: "50" } });

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "failed" } });
    expect(await screen.findByText("1-50 of 120")).toBeTruthy();
    expect(client.nudge.admin.sends).toHaveBeenLastCalledWith({
      query: { status: "failed", offset: "0", limit: "50" },
    });
  });

  it("api error shows the message", async () => {
    const client = fakeClient({
      sequences: vi.fn(() => Promise.resolve({ data: null, error: { message: "forbidden", status: 403 } })),
    });
    render(<NudgeAdmin client={client} now={NOW} />);
    expect(await screen.findByText("forbidden")).toBeTruthy();
  });

  it("shows loading, then empty", async () => {
    render(<NudgeAdmin client={fakeClient()} now={NOW} defaultTab="plan" />);
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(await screen.findByText("Nothing yet")).toBeTruthy();
  });

  it('labels override replaces "Sequences"', async () => {
    render(<NudgeAdmin client={fakeClient()} now={NOW} labels={{ sequences: "Séquences" }} />);
    expect(screen.getByRole("tab", { name: "Séquences" })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: "Sequences" })).toBeNull();
    await screen.findByLabelText("Mode: welcome");
  });

  it("reads step delays as days when they are whole days", () => {
    expect(delayLabel("5d", "Day")).toBe("Day 5");
    expect(delayLabel("48h", "Day")).toBe("Day 2");
    expect(delayLabel("2w", "Jour")).toBe("Jour 14");
    expect(delayLabel("36h", "Day")).toBe("+36h");
    expect(delayLabel("30m", "Day")).toBe("+30m");
  });

  it("syncs the tab with ?nudgeTab=", async () => {
    window.history.replaceState(null, "", "/admin?nudgeTab=sends&x=1");
    render(<NudgeAdmin client={fakeClient()} now={NOW} />);
    expect((await screen.findByRole("tab", { name: "Sent" })).getAttribute("aria-selected")).toBe("true");
    await screen.findByText("Nothing yet");
    fireEvent.click(screen.getByRole("tab", { name: "Next run" }));
    expect(window.location.search).toBe("?nudgeTab=plan&x=1");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(
      screen.getByRole("tab", { name: "Next run" }).id,
    );
    await screen.findByText("Nothing yet");
  });
});

const prefs = (over: Record<string, unknown> = {}) => ({
  all: true,
  suppressed: false,
  canResubscribe: true,
  sequences: [
    { id: "welcome", label: "Welcome tips", description: "Getting started", subscribed: true },
    { id: "digest", label: "Digest", subscribed: false },
  ],
  ...over,
});

function prefsClient(initial = prefs(), after = prefs()) {
  const get = vi.fn((_args?: unknown) => ok(initial));
  const update = vi.fn((_body: unknown, _opts?: unknown) => ok(after));
  return { client: { nudge: { preferences: Object.assign(get, { update }) } } as never, get, update };
}

describe("NudgePreferences", () => {
  // Enforced by `pnpm typecheck`, like the admin one: no cast needed for the real client.
  it("accepts the real Better Auth client", () => {
    const real: NudgePreferencesClient = createAuthClient({
      baseURL: "http://localhost:3000",
      plugins: [nudgeClient()],
    });
    expect(typeof real.nudge.preferences.update).toBe("function");
  });

  it("toggles a sequence", async () => {
    const { client, update } = prefsClient();
    render(<NudgePreferences client={client} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Welcome tips/ }));
    expect(update).toHaveBeenCalledWith({ scope: "welcome", subscribed: false });
  });

  it("sends the token of an email link", async () => {
    const { client, get, update } = prefsClient();
    render(<NudgePreferences client={client} token="tok" />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Welcome tips/ }));
    expect(get).toHaveBeenCalledWith({ query: { t: "tok" } });
    cleanup();
    render(<NudgePreferences client={client} />);
    await screen.findAllByRole("checkbox");
    expect(get).toHaveBeenLastCalledWith({ query: {} });
    expect(update).toHaveBeenCalledWith({ scope: "welcome", subscribed: false }, { query: { t: "tok" } });
  });

  it("shows the suppressed notice and no toggles", async () => {
    const { client } = prefsClient(prefs({ suppressed: true }));
    render(<NudgePreferences client={client} />);
    expect(await screen.findByText("This address no longer receives our emails.")).toBeTruthy();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  it("an unchecked row cannot be turned back on without a session", async () => {
    const { client, update } = prefsClient(prefs({ canResubscribe: false }));
    render(<NudgePreferences client={client} token="tok" />);
    const digest = (await screen.findByRole("checkbox", { name: /Digest/ })) as HTMLInputElement;
    expect(digest.disabled).toBe(true);
    expect(screen.getAllByText("Sign in to turn this back on")).toHaveLength(1);
    expect((screen.getByRole("checkbox", { name: /Welcome tips/ }) as HTMLInputElement).disabled).toBe(false);
    fireEvent.click(digest);
    expect(update).not.toHaveBeenCalled();
  });

  it("with all turned off the sequences show unsubscribed and disabled", async () => {
    const { client } = prefsClient(prefs({ all: false }));
    render(<NudgePreferences client={client} />);
    const welcome = (await screen.findByRole("checkbox", { name: /Welcome tips/ })) as HTMLInputElement;
    expect(welcome.checked).toBe(false);
    expect(welcome.disabled).toBe(true);
    expect((screen.getByRole("checkbox", { name: "All our reminder emails" }) as HTMLInputElement).disabled).toBe(
      false,
    );
  });

  it("shows the server's error as an alert and keeps the row", async () => {
    const { client, update } = prefsClient();
    update.mockImplementation(
      () => Promise.resolve({ data: null, error: { message: "this address is suppressed" } }) as never,
    );
    render(<NudgePreferences client={client} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Welcome tips/ }));
    expect((await screen.findByRole("alert")).textContent).toBe("this address is suppressed");
  });

  it("disables the toggles while a request is in flight", async () => {
    const { client, update } = prefsClient();
    let answer: (v: unknown) => void = () => {};
    update.mockImplementation(() => new Promise((r) => (answer = r)) as never);
    render(<NudgePreferences client={client} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Welcome tips/ }));
    for (const box of screen.getAllByRole("checkbox")) expect((box as HTMLInputElement).disabled).toBe(true);
    answer({ data: prefs(), error: null });
    await vi.waitFor(() =>
      expect((screen.getByRole("checkbox", { name: "All our reminder emails" }) as HTMLInputElement).disabled).toBe(
        false,
      ),
    );
    expect(update).toHaveBeenCalledTimes(1);
  });

  it("speaks French with locale fr", async () => {
    const { client } = prefsClient(prefs({ canResubscribe: false }));
    render(<NudgePreferences client={client} locale="fr" />);
    expect(await screen.findByText("Connectez-vous pour réactiver cette relance")).toBeTruthy();
  });
});

describe("People tab", () => {
  const record = {
    user: { id: "u1", email: "ada@example.com", name: "Ada", createdAt: hoursAgo(500) },
    activity: [],
    sends: [sendRow({}), sendRow({ id: "s2", status: "claimed", stuck: true, subject: "Stuck one" })],
    unsubscribes: [{ scope: "digest", reason: "user", createdAt: hoursAgo(5) }],
  };

  it("finds a user by email, resubscribes a scope and exports JSON", async () => {
    const user = vi.fn((_args: unknown) => ok(record));
    const unsubscribe = vi.fn((_body: unknown) => ok({ ok: true as const }));
    const client = fakeClient({ user, unsubscribe });
    const create = vi.fn(() => "blob:x");
    const revoke = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }));
    // The link must be in the document when clicked (Firefox), and gone after.
    let attached = false;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      attached = this.isConnected;
    });
    try {
      render(<NudgeAdmin client={client} now={NOW} defaultTab="people" />);
      fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ada@example.com" } });
      fireEvent.click(screen.getByRole("button", { name: "Find" }));
      expect(await screen.findByText("Ada")).toBeTruthy();
      expect(user).toHaveBeenCalledWith({ query: { email: "ada@example.com" } });
      expect(screen.getByText("Stuck")).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Resubscribe" }));
      expect(unsubscribe).toHaveBeenCalledWith({ userId: "u1", scope: "digest", subscribed: true });
      await vi.waitFor(() => expect(user).toHaveBeenCalledTimes(2));

      expect(screen.getByText("By the person")).toBeTruthy();
      fireEvent.click(await screen.findByRole("button", { name: "Export JSON" }));
      expect(create).toHaveBeenCalledTimes(1);
      expect(attached).toBe(true);
      expect(document.querySelector("a[download]")).toBeNull();
      const blob = (create.mock.calls[0] as unknown as [Blob])[0];
      expect(JSON.parse(await blob.text()).user.email).toBe("ada@example.com");
      await vi.waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:x"));
      expect(screen.getByText(/auth\.api\.nudgeExportUser/)).toBeTruthy();
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("unsubscribes from all at once, and suppresses only after the inline confirmation", async () => {
    const user = vi.fn((_args: unknown) => ok(record));
    const unsubscribe = vi.fn((_body: unknown) => ok({ ok: true as const }));
    render(<NudgeAdmin client={fakeClient({ user, unsubscribe })} now={NOW} defaultTab="people" />);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    fireEvent.click(await screen.findByRole("button", { name: "Unsubscribe from all" }));
    expect(unsubscribe).toHaveBeenLastCalledWith({ userId: "u1", scope: "all", subscribed: false });
    await vi.waitFor(() => expect(user).toHaveBeenCalledTimes(2));

    fireEvent.click(await screen.findByRole("button", { name: "Suppress" }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Nothing will be sent to it, transactional emails included/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Suppress" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(unsubscribe).toHaveBeenLastCalledWith({ userId: "u1", scope: "suppressed", subscribed: false });
  });

  it("hides the actions already taken", async () => {
    const done = {
      ...record,
      unsubscribes: [
        { scope: "all", reason: "user", createdAt: hoursAgo(5) },
        { scope: "suppressed", reason: "bounce", createdAt: hoursAgo(4) },
      ],
    };
    render(<NudgeAdmin client={fakeClient({ user: vi.fn(() => ok(done)) })} now={NOW} defaultTab="people" />);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect(await screen.findAllByRole("button", { name: "Resubscribe" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Unsubscribe from all" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Suppress" })).toBeNull();
  });

  it("shows the error when nobody matches", async () => {
    const user = vi.fn((_args: unknown) => Promise.resolve({ data: null, error: { message: "user not found" } }));
    render(<NudgeAdmin client={fakeClient({ user })} now={NOW} defaultTab="people" />);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "x@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    expect((await screen.findByRole("alert")).textContent).toBe("user not found");
  });
});

describe("locale", () => {
  it("relative times use Intl with the locale prop", async () => {
    const client = fakeClient({
      plan: vi.fn(() => ok({ rows: [planRow({ dueAt: hoursAgo(3) })], counts: {}, truncated: false, errors: {} })),
    });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="plan" locale="fr" />);
    expect(await screen.findByText("il y a 3 heures")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Personnes" })).toBeTruthy();
  });

  it("under a minute reads just now, in either language", () => {
    const soon = new Date(NOW.getTime() + 20_000);
    expect(ago(soon, NOW, "en")).toBe("just now");
    expect(ago(soon, NOW, "fr", frLabels.justNow)).toBe("à l'instant");
    expect(ago(new Date(NOW.getTime() - 5 * 60_000), NOW, "en")).toBe("5 minutes ago");
  });

  it("frLabels covers every key of defaultLabels", () => {
    expect(Object.keys(frLabels).sort()).toEqual(Object.keys(defaultLabels).sort());
  });
});

describe("headless hooks", () => {
  it("useNudgeSequences loads, and setMode updates data once the server accepts", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useNudgeSequences(client));
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.data?.sequences).toHaveLength(2));
    await act(() => result.current.setMode("welcome", "live"));
    expect(client.nudge.admin.mode).toHaveBeenCalledWith({ sequence: "welcome", mode: "live" });
    expect(result.current.data?.sequences[0]).toMatchObject({ mode: "live", source: "admin" });
    await act(() => result.current.sendTest({ sequence: "welcome", step: "5d" }));
    expect(client.nudge.admin.testSend).toHaveBeenCalledWith({ sequence: "welcome", step: "5d" });
  });

  it("an error carries the server's sentence, code and status", async () => {
    const client = fakeClient({
      plan: vi.fn(() => Promise.resolve({ data: null, error: { error: "forbidden", code: "FORBIDDEN", status: 403 } })),
    });
    const { result } = renderHook(() => useNudgePlan(client));
    await waitFor(() => expect(result.current.error).toBeInstanceOf(NudgeClientError));
    expect(result.current.error).toMatchObject({ message: "forbidden", code: "FORBIDDEN", status: 403 });
    expect(result.current.loading).toBe(false);
  });

  it("useNudgeSends sends the filters, and reload asks again", async () => {
    const client = fakeClient();
    const { result, rerender } = renderHook((f: NudgeSendsFilters) => useNudgeSends(client, f), {
      initialProps: { status: "failed" } as NudgeSendsFilters,
    });
    await waitFor(() => expect(result.current.data).toEqual({ rows: [], total: 0 }));
    expect(client.nudge.admin.sends).toHaveBeenLastCalledWith({
      query: { offset: "0", limit: "50", status: "failed" },
    });
    rerender({ sequence: "welcome", offset: 50, limit: 10 });
    await waitFor(() =>
      expect(client.nudge.admin.sends).toHaveBeenLastCalledWith({
        query: { offset: "50", limit: "10", sequence: "welcome" },
      }),
    );
    act(() => result.current.reload());
    await waitFor(() => expect(client.nudge.admin.sends).toHaveBeenCalledTimes(3));
  });

  it("useNudgePerson looks a person up, then acts on them and reloads", async () => {
    const record = {
      user: { id: "u1", email: "ada@example.com", name: "Ada", createdAt: hoursAgo(5) },
      activity: [],
      sends: [],
      unsubscribes: [],
    };
    const user = vi.fn((_args: unknown) => ok(record));
    const unsubscribe = vi.fn((_body: unknown) => ok({ ok: true as const }));
    const client = fakeClient({ user, unsubscribe });
    const { result } = renderHook(() => useNudgePerson(client));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.data).toBeNull();
    expect(user).not.toHaveBeenCalled();
    act(() => result.current.lookup(" ada@example.com "));
    await waitFor(() => expect(result.current.data?.user.id).toBe("u1"));
    expect(user).toHaveBeenCalledWith({ query: { email: "ada@example.com" } });
    await act(() => result.current.unsubscribe());
    await act(() => result.current.suppress());
    await act(() => result.current.resubscribe("digest"));
    expect(unsubscribe.mock.calls.map((c) => c[0])).toEqual([
      { userId: "u1", scope: "all", subscribed: false },
      { userId: "u1", scope: "suppressed", subscribed: false },
      { userId: "u1", scope: "digest", subscribed: true },
    ]);
    await waitFor(() => expect(user).toHaveBeenCalledTimes(4));
  });

  it("useNudgePerson refuses to act while a lookup loads or after it fails, so it never acts on the previous person", async () => {
    const alice = {
      user: { id: "alice", email: "alice@example.com", name: "Alice", createdAt: hoursAgo(5) },
      activity: [],
      sends: [],
      unsubscribes: [],
    };
    let failBob: (v: unknown) => void = () => {};
    const user = vi.fn(({ query }: { query: { email: string } }) =>
      query.email.toLowerCase() === "alice@example.com"
        ? ok(alice)
        : new Promise((resolve) => {
            failBob = resolve;
          }),
    );
    const unsubscribe = vi.fn((_body: unknown) => ok({ ok: true as const }));
    const client = fakeClient({ user, unsubscribe });
    const { result } = renderHook(() => useNudgePerson(client));
    act(() => result.current.lookup("Alice@example.com"));
    await waitFor(() => expect(result.current.data?.user.id).toBe("alice"));

    act(() => result.current.lookup("bob@example.com"));
    await waitFor(() => expect(result.current.loading).toBe(true));
    await expect(result.current.suppress()).rejects.toMatchObject({ code: "PERSON_NOT_LOADED" });

    await act(async () =>
      failBob({ data: null, error: { error: "user not found", code: "USER_NOT_FOUND", status: 404 } }),
    );
    await waitFor(() => expect(result.current.error?.code).toBe("USER_NOT_FOUND"));
    expect(result.current.data?.user.id).toBe("alice");
    await expect(result.current.suppress()).rejects.toBeInstanceOf(NudgeClientError);
    await expect(result.current.unsubscribe()).rejects.toMatchObject({ code: "PERSON_NOT_LOADED" });
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("useNudgePreferences passes the token and replaces data with the update's answer", async () => {
    const { client, get, update } = prefsClient(prefs(), prefs({ all: false }));
    const { result } = renderHook(() => useNudgePreferences(client, { token: "tok" }));
    await waitFor(() => expect(result.current.data?.all).toBe(true));
    expect(get).toHaveBeenCalledWith({ query: { t: "tok" } });
    await act(() => result.current.update("all", false));
    expect(update).toHaveBeenCalledWith({ scope: "all", subscribed: false }, { query: { t: "tok" } });
    expect(result.current.data?.all).toBe(false);
    expect(result.current.updating).toBe(false);
  });

  it("useNudgePreferences keeps the newest update's answer when an older one arrives after it", async () => {
    const { client, update } = prefsClient();
    const answers: ((v: unknown) => void)[] = [];
    update.mockImplementation(() => new Promise((resolve) => answers.push(resolve as (v: unknown) => void)));
    const { result } = renderHook(() => useNudgePreferences(client));
    await waitFor(() => expect(result.current.data?.all).toBe(true));
    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.update("all", false);
      second = result.current.update("all", true);
    });
    await act(async () => {
      answers[1]({ data: prefs({ all: true, sequences: [] }), error: null });
      await second;
    });
    await act(async () => {
      answers[0]({ data: prefs({ all: false }), error: null });
      await first;
    });
    expect(result.current.data).toMatchObject({ all: true, sequences: [] });
    expect(result.current.updating).toBe(false);
  });

  it("useNudgePreferences flips a switch before the server answers, then keeps the answer", async () => {
    const { client, update } = prefsClient();
    const answers: ((v: unknown) => void)[] = [];
    update.mockImplementation(() => new Promise((resolve) => answers.push(resolve as (v: unknown) => void)));
    const { result } = renderHook(() => useNudgePreferences(client));
    await waitFor(() => expect(result.current.data?.all).toBe(true));
    const done: Promise<unknown>[] = [];
    act(() => {
      done.push(result.current.update("welcome", false));
    });
    // Flipped at once; "all" and the other sequence untouched.
    expect(result.current.data).toMatchObject({ all: true, sequences: [{ subscribed: false }, { subscribed: false }] });
    expect(result.current.updating).toBe(true);
    act(() => {
      done.push(result.current.update("all", false));
    });
    expect(result.current.data?.all).toBe(false);
    await act(async () => {
      for (const answer of answers) answer({ data: prefs({ all: false }), error: null });
      await Promise.all(done);
    });
    expect(result.current.data?.all).toBe(false);
    expect(result.current.updating).toBe(false);
  });

  it("useNudgePreferences rolls the switch back and rejects when the server refuses", async () => {
    const { client, update } = prefsClient();
    update.mockImplementation(
      () =>
        Promise.resolve({
          data: null,
          error: { error: "this address is suppressed", code: "ADDRESS_SUPPRESSED", status: 403 },
        }) as never,
    );
    const { result } = renderHook(() => useNudgePreferences(client));
    await waitFor(() => expect(result.current.data?.all).toBe(true));
    let failed: unknown;
    await act(async () => {
      failed = await result.current.update("all", false).catch((e: unknown) => e);
    });
    expect(failed).toMatchObject({ code: "ADDRESS_SUPPRESSED" });
    expect(result.current.data?.all).toBe(true);
    await act(async () => {
      failed = await result.current.update("digest", true).catch((e: unknown) => e);
    });
    expect(result.current.data?.sequences[1].subscribed).toBe(false);
    expect(result.current.updating).toBe(false);
  });

  it("useNudgeEmailPreview renders one step and sends a test", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useNudgeEmailPreview(client, { sequence: "welcome", step: "5d" }));
    await waitFor(() => expect(result.current.data?.subject).toBe("Welcome aboard"));
    await act(() => result.current.sendTest());
    expect(client.nudge.admin.testSend).toHaveBeenCalledWith({ sequence: "welcome", step: "5d" });
  });
});

describe("standalone views and unstyled", () => {
  const classes = (root: HTMLElement) =>
    [root, ...root.querySelectorAll("*")].flatMap((e) => [...e.classList]).filter((c) => c.startsWith("nudge-"));

  it("each tab renders on its own", async () => {
    render(<NudgeSequences client={fakeClient()} now={NOW} />);
    expect(await screen.findByText("Welcome series")).toBeTruthy();
    cleanup();
    render(<NudgePlan client={fakeClient()} now={NOW} />);
    expect(await screen.findByText("Nothing yet")).toBeTruthy();
    cleanup();
    render(<NudgeSends client={fakeClient()} now={NOW} />);
    expect(await screen.findByLabelText("Status")).toBeTruthy();
    cleanup();
    render(<NudgePerson client={fakeClient()} now={NOW} locale="fr" />);
    expect(screen.getByRole("button", { name: frLabels.find })).toBeTruthy();
    cleanup();
    render(<NudgeEmailPreview client={fakeClient()} sequence="welcome" step="5d" />);
    expect(await screen.findByText("Welcome aboard")).toBeTruthy();
  });

  it("unstyled drops every nudge- class, and the default keeps them", async () => {
    const styled = render(<NudgeAdmin client={fakeClient()} now={NOW} />);
    await screen.findByText("Welcome series");
    expect(classes(styled.container)).toContain("nudge-admin");
    cleanup();
    const bare = render(<NudgeAdmin client={fakeClient()} now={NOW} unstyled />);
    await screen.findByText("Welcome series");
    fireEvent.click(screen.getByRole("button", { name: /^Day 5\s*5d$/ }));
    await screen.findByText("Welcome aboard");
    expect(classes(bare.container)).toEqual([]);
    cleanup();
    const prefsRoot = render(<NudgePreferences client={prefsClient().client} unstyled />);
    await screen.findAllByRole("checkbox");
    expect(classes(prefsRoot.container)).toEqual([]);
  });

  it("colorScheme pins the palette with data-nudge-scheme on every root; system leaves it to the page", async () => {
    const scheme = (c: HTMLElement) => (c.firstElementChild as HTMLElement).getAttribute("data-nudge-scheme");
    const roots = [
      render(<NudgeAdmin client={fakeClient()} now={NOW} colorScheme="dark" />),
      render(<NudgePlan client={fakeClient()} now={NOW} colorScheme="dark" />),
      render(<NudgeEmailPreview client={fakeClient()} sequence="welcome" step="5d" colorScheme="dark" />),
      render(<NudgePreferences client={prefsClient().client} colorScheme="dark" />),
    ];
    for (const r of roots) expect(scheme(r.container)).toBe("dark");
    cleanup();
    expect(scheme(render(<NudgePreferences client={prefsClient().client} colorScheme="light" />).container)).toBe(
      "light",
    );
    cleanup();
    expect(scheme(render(<NudgeAdmin client={fakeClient()} now={NOW} colorScheme="system" />).container)).toBeNull();
    expect(scheme(render(<NudgeSends client={fakeClient()} now={NOW} />).container)).toBeNull();
  });
});
