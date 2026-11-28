// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createAuthClient } from "better-auth/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nudgeClient } from "../src/client";
import {
  defaultLabels,
  frLabels,
  NudgeAdmin,
  type NudgeAdminClient,
  NudgePreferences,
  type NudgePreferencesClient,
} from "../src/react";
import { ago } from "../src/react/shared";

const NOW = new Date("2026-11-28T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const ok = <T,>(data: T) => Promise.resolve({ data, error: null });

const sequences = [
  {
    id: "welcome",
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

  it("renders sequences with their mode", async () => {
    render(<NudgeAdmin client={fakeClient()} now={NOW} />);
    const select = (await screen.findByLabelText("Mode: welcome")) as HTMLSelectElement;
    expect(select.value).toBe("dry_run");
    expect((screen.getByLabelText("Mode: paused_search") as HTMLSelectElement).value).toBe("off");
    expect(screen.getByRole("button", { name: "+5d · marketing" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "+48h · marketing" })).toBeTruthy();
  });

  it("choosing live asks for inline confirmation before calling setMode", async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    fireEvent.change(await screen.findByLabelText("Mode: welcome"), { target: { value: "live" } });
    expect(screen.getByText("Go live? Real emails will be sent.")).toBeTruthy();
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Go live? Real emails will be sent.")).toBeNull();
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Mode: welcome"), { target: { value: "live" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(client.nudge.admin.mode).toHaveBeenCalledWith({ sequence: "welcome", mode: "live" });
    await vi.waitFor(() => expect((screen.getByLabelText("Mode: welcome") as HTMLSelectElement).value).toBe("live"));
  });

  it("choosing off calls setMode without confirmation", async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    fireEvent.change(await screen.findByLabelText("Mode: welcome"), { target: { value: "off" } });
    expect(client.nudge.admin.mode).toHaveBeenCalledWith({ sequence: "welcome", mode: "off" });
    await vi.waitFor(() => expect((screen.getByLabelText("Mode: welcome") as HTMLSelectElement).value).toBe("off"));
  });

  it('clicking a step renders the preview iframe with sandbox="" and the subject', async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    fireEvent.click(await screen.findByRole("button", { name: "+5d · marketing" }));
    expect(await screen.findByText("Welcome aboard")).toBeTruthy();
    const frame = screen.getByTitle("Email preview") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("srcdoc")).toBe("<p>Hi Ada</p>");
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
    const welcome = screen.getByText("welcome", { selector: ".nudge-seq-id" }).closest("li") as HTMLElement;
    expect(within(welcome).getByText("Due").nextSibling?.textContent).toBe("2");
    expect(within(welcome).getByText("Unsubscribed").nextSibling?.textContent).toBe("4");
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

      fireEvent.click(await screen.findByRole("button", { name: "Export JSON (admin view, last 100 sends)" }));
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
