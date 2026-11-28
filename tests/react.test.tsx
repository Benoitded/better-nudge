// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createAuthClient } from "better-auth/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { nudgeClient } from "../src/client";
import { NudgeAdmin, type NudgeAdminClient } from "../src/react";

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
    expect(within(ada).getByText("3h ago")).toBeTruthy();
    expect(within(ada).getByText("Will send")).toBeTruthy();
    const bob = screen.getByText("bob@example.com").closest("tr") as HTMLElement;
    expect(within(bob).getByText("Dry run")).toBeTruthy();
    const welcome = screen.getByText("welcome", { selector: ".nudge-seq-id" }).closest("li") as HTMLElement;
    expect(within(welcome).getByText("Due").nextSibling?.textContent).toBe("2");
    expect(within(welcome).getByText("Unsubscribed").nextSibling?.textContent).toBe("4");
    expect(screen.getByRole("alert").textContent).toBe("crm down");
    expect(screen.getByText("Showing the first 500 emails due.")).toBeTruthy();
  });

  it('a claimed row older than 1h shows "unknown"', async () => {
    const client = fakeClient({
      sends: vi.fn(() =>
        ok({
          rows: [
            sendRow({ id: "a", to: "old@example.com", status: "claimed", createdAt: hoursAgo(2) }),
            sendRow({ id: "b", to: "new@example.com", status: "claimed", createdAt: hoursAgo(0.5) }),
            sendRow({ id: "c", to: "bad@example.com", status: "failed", error: "provider said no" }),
          ],
          total: 3,
        }),
      ),
    });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="sends" />);
    const old = (await screen.findByText("old@example.com")).closest("tr") as HTMLElement;
    expect(within(old).getByText("Unknown")).toBeTruthy();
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
