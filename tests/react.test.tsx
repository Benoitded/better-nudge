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
  NudgeEmails,
  NudgePerson,
  NudgePlan,
  NudgePreferences,
  type NudgePreferencesClient,
  NudgeSends,
  type NudgeSendsFilters,
  NudgeSequences,
  useNudgeEmailPreview,
  useNudgeEmails,
  useNudgePerson,
  useNudgePlan,
  useNudgePreferences,
  useNudgeSends,
  useNudgeSequences,
} from "../src/react";
import { DEFAULT_PALETTE, fieldLabel, frameHtml } from "../src/react/EmailsTab";
import { ago, delayLabel, fill } from "../src/react/shared";

const NOW = new Date("2026-11-28T12:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const ok = <T,>(data: T) => Promise.resolve({ data, error: null });
const day = (date: string, sent = 0, dryRun = 0, failed = 0, counted = true) => ({
  date,
  counted,
  sent,
  dryRun,
  failed,
});

const sequences = [
  {
    id: "welcome",
    label: "Welcome series",
    description: "Day 5 to 10",
    mode: "dry_run" as const,
    source: "config" as const,
    scope: "user" as const,
    start: { kind: "first" as const, event: "signup" },
    stopWhen: [{ kind: "first" as const, event: "first_search" }, { kind: "custom" as const }],
    steps: [
      {
        id: "5d",
        after: "5d" as const,
        category: "marketing" as const,
        preview: {
          name: "Sam",
          user: { prenom: "Camille", plan: 2 },
          data: { city: "Lyon", count: 3, trialEnds: "Friday" },
          labels: { city: "City of the search", prenom: "Prénom" },
        },
        counts: { sent30d: 30, dryRun30d: 0, failed30d: 2 },
      },
      {
        id: "10d",
        after: "10d" as const,
        category: "transactional" as const,
        counts: { sent30d: 10, dryRun30d: 0, failed30d: 0 },
      },
    ],
    counts: { sent30d: 40, dryRun30d: 3, failed30d: 2 },
    // The server's 30 days, oldest first; it could not count the two oldest in full.
    daily: [
      day("2026-10-30", 0, 0, 0, false),
      day("2026-10-31", 0, 0, 0, false),
      ...Array.from({ length: 26 }, (_, i) => day(`2026-11-${String(i + 1).padStart(2, "0")}`)),
      day("2026-11-27", 3),
      day("2026-11-28", 5, 0, 1),
    ],
  },
  {
    id: "paused_search",
    mode: "off" as const,
    source: "admin" as const,
    start: null,
    stopWhen: [],
    steps: [{ id: "48h", after: "48h" as const, category: "marketing" as const }],
    counts: { sent30d: 0 },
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

const emptyPlan = { rows: [], counts: {}, stepCounts: {}, truncated: false, errors: {} };
const statusCounts = { sent: 0, dry_run: 0, failed: 0, claimed: 0, stuck: 0 };

function fakeClient(over: Record<string, ReturnType<typeof vi.fn>> = {}) {
  const admin = {
    sequences: vi.fn(() => ok({ sequences, unsubscribes30d: 2, sendToUnverified: false, from: "Acme <hi@acme.test>" })),
    mode: vi.fn(() => ok({ ok: true as const })),
    plan: vi.fn(() => ok(emptyPlan)),
    sends: vi.fn(() => ok({ rows: [], total: 0, statusCounts })),
    preview: vi.fn((_body: unknown) =>
      ok({
        subject: "Welcome aboard",
        html: "<p>Hi Ada</p>",
        text: "Hi Ada",
        from: "Acme <hi@acme.test>",
        to: "me@acme.test",
      }),
    ),
    testSend: vi.fn((_body: unknown) => ok({ ok: true as const, id: "e1" })),
    unsubscribe: vi.fn((_body: unknown) => ok({ ok: true as const })),
    ...over,
  };
  return { nudge: { admin } } as unknown as NudgeAdminClient & { nudge: { admin: typeof admin } };
}

/** The row of a sequence in the ledger. */
const ledgerRow = async (name: string) => (await screen.findAllByText(name))[0].closest("li") as HTMLElement;
/** Opens the mode menu of a sequence and returns it. */
const openMode = async (name: string) => {
  const row = await ledgerRow(name);
  fireEvent.click(within(row).getByRole("button", { expanded: false, name: /Live|Dry run|Off/ }));
  return within(row).getByRole("group", { name: `Mode: ${name}` });
};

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

  it("the ledger: a summary from real counts, a row per sequence with its days, sent, stopped now, failed and mode", async () => {
    const client = fakeClient({
      plan: vi.fn(() =>
        ok({ ...emptyPlan, counts: { welcome: { due: 4, stopped: 7 }, paused_search: {} }, stepCounts: {} }),
      ),
    });
    // The admin's clock is past midnight UTC, the server's last day is still the 28th: the bars follow the server.
    render(<NudgeAdmin client={client} now={new Date("2026-11-29T00:30:00Z")} />);
    const summary = (await screen.findByText(/emails sent in the last 30 days/)).closest("p") as HTMLElement;
    expect(summary.textContent).toBe(
      "40 emails sent in the last 30 days. 3 recorded as dry runs. Right now 7 are held back because the person already acted. 2 unsubscribes in the last 30 days.",
    );
    // welcome is a dry run: its 4 due would be recorded, not sent, so the header counts none of them.
    expect(await screen.findByText("0 due at the next run")).toBeTruthy();
    const welcome = await ledgerRow("Welcome series");
    expect(within(welcome).getByText("Day 5 to 10")).toBeTruthy();
    expect(within(welcome).getByText("Sent:").parentElement?.textContent).toBe("Sent: 40");
    expect(within(welcome).getByText("Stopped now:").parentElement?.textContent).toBe("Stopped now: 7");
    expect(within(welcome).getByText("Failed:").parentElement?.textContent).toBe("Failed: 2");
    // 30 slots, the last today; a day the server left out has no bar, and hovering says why.
    const chart = within(welcome).getByRole("img");
    expect(chart.getAttribute("aria-label")).toBe("Last 30 days: 8 sent, 0 dry runs, 1 failed, 2 days not counted");
    const slots = chart.querySelectorAll(".nudge-spark-slot");
    expect(slots).toHaveLength(30);
    expect(chart.querySelectorAll(".nudge-spark-gap")).toHaveLength(2);
    fireEvent.mouseEnter(slots[29]);
    expect(within(chart).getByText("Today")).toBeTruthy();
    expect(within(chart).getByText("5 sent, 1 failed")).toBeTruthy();
    fireEvent.mouseEnter(slots[0]);
    expect(
      within(chart).getByText("Not counted: over 10,000 emails in 30 days, only the newest 10,000 are read"),
    ).toBeTruthy();
    // An off sequence has no "stopped now": the plan does not evaluate it.
    const paused = await ledgerRow("paused_search");
    expect(within(paused).getByText("Stopped now:").parentElement?.textContent).toBe("Stopped now: –");
  });

  it("a row opens on its steps: subject, counts, due now, Preview to the Emails tab, Send test, and its rules", async () => {
    const client = fakeClient({
      plan: vi.fn(() =>
        ok({ ...emptyPlan, counts: { welcome: { due: 1 } }, stepCounts: { welcome: { "5d": { due: 1 } } } }),
      ),
    });
    render(<NudgeAdmin client={client} now={NOW} />);
    const row = await ledgerRow("Welcome series");
    // The table renders no subject: each step's is rendered once its sequence opens.
    expect(client.nudge.admin.preview).not.toHaveBeenCalled();
    const toggle = within(row).getByRole("button", { name: /Welcome series/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const steps = await within(row).findAllByText("Welcome aboard");
    expect(steps).toHaveLength(2);
    expect(client.nudge.admin.preview).toHaveBeenCalledTimes(2);
    // Closed and opened again: the subjects come from the session's cache.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(await within(row).findAllByText("Welcome aboard")).toHaveLength(2);
    expect(client.nudge.admin.preview).toHaveBeenCalledTimes(2);
    const first = (await within(row).findAllByText("Welcome aboard"))[0].closest("li") as HTMLElement;
    expect(within(first).getByText("Day 5")).toBeTruthy();
    expect(within(first).getByText("30 sent")).toBeTruthy();
    // A dry run sends nothing: the step says what the next run would record.
    expect(within(first).getByText("1 would be recorded")).toBeTruthy();
    expect(within(first).getByText("2 failed")).toBeTruthy();
    expect(within(row).getByText("at signup")).toBeTruthy();
    expect(within(row).getByText("on first_search or on a custom condition")).toBeTruthy();
    expect(within(row).getByText("Marketing and transactional steps")).toBeTruthy();

    fireEvent.click(within(first).getByRole("button", { name: "Send test" }));
    expect(await within(first).findByText("Test sent")).toBeTruthy();
    expect(client.nudge.admin.testSend).toHaveBeenCalledWith({ sequence: "welcome", step: "5d" });

    fireEvent.click(within(first).getByRole("button", { name: "Preview" }));
    expect(screen.getByRole("tab", { name: "Emails" }).getAttribute("aria-selected")).toBe("true");
    expect(window.location.search).toBe("?nudgeTab=emails&email=welcome.5d");
    const picker = await screen.findByRole("group", { name: "Emails" });
    expect(within(picker).getByRole("button", { pressed: true }).textContent).toBe("Welcome series · Day 5");
  });

  it("the mode menu: buttons with aria-expanded, Escape closes it, arrow keys change nothing, live asks first", async () => {
    const client = fakeClient();
    render(<NudgeAdmin client={client} now={NOW} />);
    const row = await ledgerRow("Welcome series");
    const trigger = within(row).getByRole("button", { name: "Dry run" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const menu = within(row).getByRole("group", { name: "Mode: Welcome series" });
    const items = within(menu).getAllByRole("button");
    expect(items.map((b) => b.textContent)).toEqual([
      "OffNothing is evaluated or sent",
      "Dry runRecords what would go, sends nothing",
      "LiveSends for real at each run",
    ]);
    expect(items.map((b) => b.getAttribute("type"))).toEqual(["button", "button", "button"]);
    expect(items[1].getAttribute("aria-pressed")).toBe("true");
    for (const key of ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"]) fireEvent.keyDown(items[1], { key });
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();
    fireEvent.keyDown(items[0], { key: "Escape" });
    expect(within(row).queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    // Escape closes it wherever the focus is, like a click away.
    fireEvent.click(trigger);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(within(row).queryByRole("group")).toBeNull();

    // Picking the current mode changes nothing; Live asks above the ledger first.
    fireEvent.click(within(await openMode("Welcome series")).getByRole("button", { name: /^Dry run/ }));
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();
    fireEvent.click(within(await openMode("Welcome series")).getByRole("button", { name: /^Live/ }));
    expect(screen.getByText("Turn on Welcome series? Real emails go out from the next run.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(client.nudge.admin.mode).not.toHaveBeenCalled();
    fireEvent.click(within(await openMode("Welcome series")).getByRole("button", { name: /^Live/ }));
    fireEvent.click(screen.getByRole("button", { name: "Go live" }));
    expect(client.nudge.admin.mode).toHaveBeenCalledWith({ sequence: "welcome", mode: "live" });
    await vi.waitFor(() => expect(within(row).getByRole("button", { name: "Live" })).toBeTruthy());
    // The plan reloads: due counts depend on the mode.
    await vi.waitFor(() => expect(client.nudge.admin.plan).toHaveBeenCalledTimes(2));

    fireEvent.click(within(await openMode("Welcome series")).getByRole("button", { name: /^Off/ }));
    expect(client.nudge.admin.mode).toHaveBeenLastCalledWith({ sequence: "welcome", mode: "off" });
  });

  it("the playground renders sample values from the step's preview, edits them, and sends a test with them", async () => {
    const client = fakeClient();
    window.history.replaceState(null, "", "/?nudgeTab=emails&email=welcome.5d");
    render(<NudgeAdmin client={client} now={NOW} />);
    expect(await screen.findByTitle("Email preview")).toBeTruthy();
    expect(client.nudge.admin.preview).toHaveBeenLastCalledWith({
      sequence: "welcome",
      step: "5d",
      marks: true,
      sample: {
        data: { city: "Lyon", count: 3, trialEnds: "Friday" },
        name: "Sam",
        user: { prenom: "Camille", plan: 2 },
      },
    });
    // Only the string fields the step declares are offered, by their label or their key in words.
    expect((screen.getByLabelText("City of the search") as HTMLInputElement).value).toBe("Lyon");
    expect((screen.getByLabelText("Trial ends") as HTMLInputElement).value).toBe("Friday");
    expect(screen.queryByLabelText("Count")).toBeNull();
    // The app's own user fields too, strings only.
    expect((screen.getByLabelText("Prénom") as HTMLInputElement).value).toBe("Camille");
    expect(screen.queryByLabelText("Plan")).toBeNull();
    expect(screen.getByText("5 days after signup")).toBeTruthy();
    expect(screen.getByText("Marketing, with an unsubscribe link")).toBeTruthy();
    expect(screen.getByText(/To me@acme\.test/)).toBeTruthy();

    const testButton = () => screen.getByRole("button", { name: "Send me a test" }) as HTMLButtonElement;
    await vi.waitFor(() => expect(testButton().disabled).toBe(false));
    fireEvent.change(screen.getByLabelText("City of the search"), { target: { value: "Nantes" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Prénom"), { target: { value: "Léa" } });
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "fr" } });
    // Until the typing settles and renders, a test would not be what the screen shows.
    expect(testButton().disabled).toBe(true);
    await vi.waitFor(() =>
      expect(client.nudge.admin.preview).toHaveBeenLastCalledWith({
        sequence: "welcome",
        step: "5d",
        marks: true,
        locale: "fr",
        sample: { data: { city: "Nantes", count: 3, trialEnds: "Friday" }, name: "", user: { prenom: "Léa", plan: 2 } },
      }),
    );
    await vi.waitFor(() => expect(testButton().disabled).toBe(false));
    fireEvent.click(testButton());
    expect(await screen.findByText("Sent to me@acme.test")).toBeTruthy();
    expect(client.nudge.admin.testSend).toHaveBeenLastCalledWith({
      sequence: "welcome",
      step: "5d",
      locale: "fr",
      sample: { data: { city: "Nantes", count: 3, trialEnds: "Friday" }, name: "", user: { prenom: "Léa", plan: 2 } },
    });

    // Another email renders at once with its own values, and the URL follows.
    fireEvent.click(screen.getByRole("button", { name: "Welcome series · Day 10" }));
    expect(window.location.search).toBe("?nudgeTab=emails&email=welcome.10d");
    await vi.waitFor(() =>
      expect(client.nudge.admin.preview).toHaveBeenLastCalledWith({
        sequence: "welcome",
        step: "10d",
        marks: true,
        locale: "fr",
        sample: { data: {} },
      }),
    );
  });

  it("the playground renders for a real person once found, on a phone width, values highlighted or named", async () => {
    const marked = {
      subject: [{ text: "Hi " }, { text: "Ada", path: "user.name" }],
      html: '<p>Hi <span data-nudge-var="user.name">Ada</span></p>',
      text: null,
    };
    const preview = vi.fn((_body: unknown) =>
      ok({ subject: "Hi Ada", html: "<p>Hi Ada</p>", from: "hi@acme.test", to: "ada@example.com", marked }),
    );
    const user = vi.fn((_args: unknown) =>
      ok({
        user: { id: "u1", email: "ada@example.com", name: "Ada", createdAt: hoursAgo(500) },
        sends: [],
        unsubscribes: [],
      }),
    );
    const client = fakeClient({ preview, user });
    render(<NudgeEmails client={client} now={NOW} email="welcome.5d" />);
    await screen.findByTitle("Email preview");
    fireEvent.click(screen.getByRole("button", { name: "A real person" }));
    expect((screen.getByRole("button", { name: "Send me a test" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
    await vi.waitFor(() =>
      expect(preview).toHaveBeenLastCalledWith({ sequence: "welcome", step: "5d", marks: true, userId: "u1" }),
    );

    const frame = () => screen.getByTitle("Email preview") as HTMLIFrameElement;
    await vi.waitFor(() =>
      expect(frame().getAttribute("srcdoc")).toContain('<span data-nudge-var="user.name">Ada</span>'),
    );
    expect(frame().getAttribute("sandbox")).toBe("allow-same-origin");
    expect(screen.getByTitle("{user.name}").textContent).toBe("Ada");
    fireEvent.click(screen.getByRole("button", { name: "Variables" }));
    expect(frame().getAttribute("srcdoc")).toContain('<span data-nudge-var="user.name">{user.name}</span>');
    expect(screen.getByTitle("{user.name}").textContent).toBe("{user.name}");
    fireEvent.click(screen.getByRole("button", { name: "Phone" }));
    expect(frame().className).toContain("nudge-frame--phone");
  });

  it("frameHtml keeps the email as is without marks, and adds its highlight at the end with them", () => {
    expect(frameHtml("<p>x</p>", null, "values")).toBe("<p>x</p>");
    const html = frameHtml('<!doctype html><p><span data-nudge-var="data.city">Lyon</span></p>', "", "values");
    expect(html.startsWith("<!doctype html>")).toBe(true);
    const named = frameHtml("<p>x</p>", '<p><span data-nudge-var="data.city">Lyon</span></p>', "variables");
    expect(named.startsWith('<p><span data-nudge-var="data.city">{data.city}</span></p><style>')).toBe(true);
    // The highlight takes the admin's colours, each mark with its own text colour; unstyled adds no style.
    const dark = { mark: "#4d4012", fg: "#ededed", varFg: "#c4b5fd", varBg: "#2e2152" };
    expect(frameHtml("<p>x</p>", '<p><span data-nudge-var="a">b</span></p>', "values", dark)).toContain(
      "background:#4d4012;color:#ededed",
    );
    expect(frameHtml("<p>x</p>", '<p><span data-nudge-var="a">b</span></p>', "variables", dark)).toContain(
      "color:#c4b5fd;background:#2e2152",
    );
    expect(frameHtml("<p>x</p>", "<p>y</p>", "values", null)).toBe("<p>y</p>");
    expect(frameHtml("<p>x</p>", "<p>y</p>", "values")).toContain(DEFAULT_PALETTE.mark);
    // Variable names take the admin's --nudge-mono.
    expect(frameHtml("<p>x</p>", "<p>y</p>", "variables", { ...dark, mono: '"Berkeley Mono", monospace' })).toContain(
      'font-family:"Berkeley Mono", monospace;',
    );
  });

  it("the frame's highlight reads the admin's CSS variables, and none under unstyled", async () => {
    const marked = { subject: null, html: '<p><span data-nudge-var="user.name">Ada</span></p>', text: null };
    const preview = vi.fn(() => ok({ subject: "Hi", html: "<p>Ada</p>", marked }));
    const frame = () => screen.getByTitle("Email preview").getAttribute("srcdoc") as string;
    const { container } = render(<NudgeEmails client={fakeClient({ preview })} now={NOW} colorScheme="dark" />);
    await screen.findByTitle("Email preview");
    // What the stylesheet's dark scheme sets (happy-dom has no stylesheet here).
    const root = container.querySelector(".nudge-emails") as HTMLElement;
    root.style.setProperty("--nudge-mark", "#4d4012");
    root.style.setProperty("--nudge-fg", "#ededed");
    root.style.setProperty("--nudge-mono", '"Geist Mono", monospace');
    fireEvent.click(screen.getByRole("button", { name: "Desktop" }));
    await vi.waitFor(() => expect(frame()).toContain("background:#4d4012;color:#ededed"));
    fireEvent.click(screen.getByRole("button", { name: "Variables" }));
    await vi.waitFor(() => expect(frame()).toContain('font-family:"Geist Mono", monospace;'));
    cleanup();
    render(<NudgeEmails client={fakeClient({ preview })} now={NOW} unstyled />);
    await screen.findByTitle("Email preview");
    expect(frame()).not.toContain("<style>");
  });

  it("fieldLabel puts a key in words unless the step names it", () => {
    expect(fieldLabel("city")).toBe("City");
    expect(fieldLabel("trialEnds")).toBe("Trial ends");
    expect(fieldLabel("first_name")).toBe("First name");
    expect(fieldLabel("appURL")).toBe("App URL");
    expect(fieldLabel("city", { city: "City of the search" })).toBe("City of the search");
  });

  it("plan tab: a summary sentence, the counts per sequence, the rows due, dry-run rows and the truncation note", async () => {
    const client = fakeClient({
      plan: vi.fn(() =>
        ok({
          rows: [
            planRow({ email: "ada@example.com", dueAt: hoursAgo(3) }),
            planRow({ email: "bob@example.com", userId: "u2", mode: "dry_run" }),
          ],
          counts: { welcome: { due: 2, unsubscribed: 4 }, paused_search: {}, broken: {} },
          stepCounts: {},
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
    // welcome is in dry run: its 2 due are dry runs.
    expect(screen.getByText(/emails due live/).textContent).toBe(
      "0 emails due live and 2 in dry run, if the run started now. Nothing here sends anything.",
    );
    const summary = screen.getAllByRole("table")[0];
    expect(
      within(summary)
        .getAllByRole("columnheader")
        .map((c) => c.textContent),
    ).toEqual(["Sequence", "Due", "Unsubscribed"]);
    const welcome = within(summary).getByText("Welcome series").closest("tr") as HTMLElement;
    expect(
      within(welcome)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["2", "4"]);
    expect(screen.getByRole("alert").textContent).toBe("crm down");
    expect(screen.getByText("Showing the first 500 emails due.")).toBeTruthy();
  });

  it("sent tab: rows by day, status filter with counts, search by address, and the detail of a refused send", async () => {
    const sends = vi.fn((_args: unknown) =>
      ok({
        rows: [
          sendRow({ id: "a", to: "old@example.com", status: "claimed", stuck: true, createdAt: hoursAgo(2) }),
          sendRow({ id: "b", to: "new@example.com", status: "claimed", stuck: false, createdAt: hoursAgo(0.5) }),
          sendRow({
            id: "c",
            userId: "u9",
            to: "bad@example.com",
            status: "failed",
            error: "550 no mailbox",
            sentAt: null,
          }),
          sendRow({ id: "d", to: "ok@example.com", createdAt: hoursAgo(30), providerId: "re_1" }),
        ],
        total: 4,
        statusCounts: { sent: 1, dry_run: 0, failed: 1, claimed: 2, stuck: 1 },
      }),
    );
    const client = fakeClient({ sends });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="sends" />);
    expect(await screen.findByRole("heading", { name: /^Today/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /^Today/ }).textContent).toBe("Today0 sent, 2 to check");
    expect(screen.getByRole("heading", { name: /^Yesterday/ }).textContent).toBe("Yesterday1 sent");
    const filter = screen.getByRole("group", { name: "Status" });
    expect(
      within(filter)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["All4", "Sent1", "Dry run0", "Failed1", "Stuck1"]);
    expect(
      within(screen.getByText("old@example.com").closest("button") as HTMLElement).getByText("Stuck"),
    ).toBeTruthy();
    expect(
      within(screen.getByText("new@example.com").closest("button") as HTMLElement).getByText("Sending"),
    ).toBeTruthy();
    expect(sends).toHaveBeenCalledWith({ query: { offset: "0", limit: "50" } });

    fireEvent.click(screen.getByText("bad@example.com"));
    const detail = screen.getByRole("complementary");
    // The focus moves to the panel's heading.
    expect(document.activeElement).toBe(within(detail).getByRole("heading", { level: 3 }));
    expect(within(detail).getByText("Refused: 550 no mailbox")).toBeTruthy();
    expect(within(detail).getByText("Not retried")).toBeTruthy();
    expect(within(detail).getByText("1 of 3")).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Suppress this address" }));
    expect(client.nudge.admin.unsubscribe).toHaveBeenCalledWith({
      userId: "u9",
      scope: "suppressed",
      subscribed: false,
    });
    expect(await within(detail).findByRole("button", { name: "Suppressed" })).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    // Back on the row it came from.
    expect(document.activeElement).toBe(screen.getByText("bad@example.com").closest("button"));

    // A stuck send never stored its subject: a note says so, never the step id.
    fireEvent.click(screen.getByText("old@example.com"));
    expect(screen.getByText(/never resends in doubt/)).toBeTruthy();
    // Escape closes the panel.
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("old@example.com").closest("button"));

    // A status filter keeps the counts it has: same sequence and address, no recount.
    fireEvent.click(within(filter).getByRole("button", { name: /^Stuck/ }));
    await vi.waitFor(() =>
      expect(sends).toHaveBeenLastCalledWith({ query: { status: "stuck", offset: "0", limit: "50", counts: "0" } }),
    );
    expect(within(filter).getByRole("button", { name: /^Stuck/ }).textContent).toBe("Stuck1");
    fireEvent.change(screen.getByPlaceholderText("Search by email"), { target: { value: "old@" } });
    await vi.waitFor(() =>
      expect(sends).toHaveBeenLastCalledWith({ query: { status: "stuck", to: "old@", offset: "0", limit: "50" } }),
    );
  });

  it("sent tab pages by 50", async () => {
    const client = fakeClient({ sends: vi.fn(() => ok({ rows: [sendRow({})], total: 120, statusCounts })) });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="sends" />);
    expect(await screen.findByText("1-50 of 120")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("51-100 of 120")).toBeTruthy();
    expect(client.nudge.admin.sends).toHaveBeenLastCalledWith({ query: { offset: "50", limit: "50", counts: "0" } });
  });

  it("sent tab: a stuck send without a subject says so in the list and the panel; a refusal stays on its send", async () => {
    const sends = vi.fn((_args: unknown) =>
      ok({
        rows: [
          sendRow({ id: "a", step: "tips", subject: "", status: "claimed", stuck: true, to: "stuck@example.com" }),
          sendRow({ id: "b", userId: "u2", status: "failed", to: "x@example.com", retryable: false }),
          sendRow({ id: "c", userId: "u3", status: "failed", to: "y@example.com", retryable: false }),
        ],
        total: 3,
        statusCounts,
      }),
    );
    const unsubscribe = vi.fn((_body: unknown) => Promise.resolve({ data: null, error: { message: "boom" } }));
    render(<NudgeAdmin client={fakeClient({ sends, unsubscribe })} now={NOW} defaultTab="sends" />);
    const note = "Subject not recorded (the run stopped before sending)";
    const row = (await screen.findByText("stuck@example.com")).closest("button") as HTMLElement;
    expect(within(row).getByText(note)).toBeTruthy();
    expect(within(row).queryByText("tips")).toBeNull();
    fireEvent.click(row);
    expect(within(screen.getByRole("complementary")).getByRole("heading", { level: 3 }).textContent).toBe(note);

    fireEvent.click(screen.getByText("x@example.com"));
    fireEvent.click(screen.getByRole("button", { name: "Suppress this address" }));
    expect(await within(screen.getByRole("complementary")).findByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByText("y@example.com"));
    expect(within(screen.getByRole("complementary")).queryByRole("alert")).toBeNull();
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
    await ledgerRow("Welcome series");
  });

  it("reads step delays as days when they are whole days, and fills plural labels", () => {
    expect(delayLabel("5d", "Day")).toBe("Day 5");
    expect(delayLabel("48h", "Day")).toBe("Day 2");
    expect(delayLabel("2w", "Jour")).toBe("Jour 14");
    expect(delayLabel("36h", "Day")).toBe("+36h");
    expect(delayLabel("30m", "Day")).toBe("+30m");
    expect(fill("{n} dry run|{n} dry runs", { n: 1 })).toBe("1 dry run");
    expect(fill("{n} dry run|{n} dry runs", { n: 0 })).toBe("0 dry runs");
    expect(fill("{n} simulé|{n} simulés", { n: 0 }, "fr")).toBe("0 simulé");
    expect(fill("Turn on {name}?", { name: "Tips" })).toBe("Turn on Tips?");
  });

  it("loads the plan only once a tab shows it, shares it, and reloads it once however many modes change", async () => {
    let answer: (v: unknown) => void = () => {};
    const plan = vi.fn(() => ok(emptyPlan));
    const client = fakeClient({ plan });
    window.history.replaceState(null, "", "/?nudgeTab=sends");
    render(<NudgeAdmin client={client} now={NOW} />);
    await screen.findByText("Nothing yet");
    fireEvent.click(screen.getByRole("tab", { name: "Emails" }));
    await screen.findByTitle("Email preview");
    expect(plan).not.toHaveBeenCalled();
    // No count in the header before the plan is loaded.
    expect(screen.queryByText(/due at the next run/)).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Next run" }));
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("0 due at the next run")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Sequences" }));
    await ledgerRow("Welcome series");
    expect(plan).toHaveBeenCalledTimes(1);

    // Three mode changes while the plan reloads: one more plan after it, not three.
    plan.mockImplementation(() => new Promise((r) => (answer = r)) as never);
    for (const mode of [/^Off/, /^Dry run/, /^Off/]) {
      fireEvent.click(within(await openMode("Welcome series")).getByRole("button", { name: mode }));
      await vi.waitFor(() => expect(client.nudge.admin.mode).toHaveBeenLastCalledWith(expect.any(Object)));
    }
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(2));
    await act(async () => answer({ data: emptyPlan, error: null }));
    await vi.waitFor(() => expect(plan).toHaveBeenCalledTimes(3));
    await act(async () => answer({ data: emptyPlan, error: null }));
    expect(plan).toHaveBeenCalledTimes(3);
  });

  it("the header counts only what live sequences would send", async () => {
    const live = sequences.map((s) => (s.id === "welcome" ? { ...s, mode: "live" as const } : s));
    const client = fakeClient({
      sequences: vi.fn(() => ok({ sequences: live })),
      plan: vi.fn(() => ok({ ...emptyPlan, counts: { welcome: { due: 4 }, paused_search: { due: 9 } } })),
    });
    render(<NudgeAdmin client={client} now={NOW} />);
    expect(await screen.findByText("4 due at the next run")).toBeTruthy();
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
    user: { id: "u1", email: "ada@example.com", name: "Ada Lovelace", emailVerified: true, createdAt: hoursAgo(500) },
    activity: [],
    sends: [sendRow({}), sendRow({ id: "s2", status: "claimed", stuck: true, subject: "Stuck one" })],
    unsubscribes: [
      { scope: "paused_search", reason: "user", createdAt: hoursAgo(5) },
      { scope: "gone", reason: "admin", createdAt: hoursAgo(6) },
    ],
  };
  const find = () => {
    fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "ada@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Find" }));
  };

  it("finds a person: who they are, their emails, what they receive with per-sequence actions, and the JSON export", async () => {
    const user = vi.fn((_args: unknown) => ok(record));
    const client = fakeClient({ user });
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
      find();
      expect(await screen.findByRole("heading", { name: "Ada Lovelace" })).toBeTruthy();
      expect(screen.getByText("AL")).toBeTruthy();
      expect(screen.getByText(/ada@example\.com · Signed up/).textContent).toMatch(/· Verified$/);
      expect(user).toHaveBeenCalledWith({ query: { email: "ada@example.com" } });
      expect(screen.getByText("Stuck")).toBeTruthy();
      expect(screen.getAllByText("Welcome series · Day 5 · Nov 28, 2026")).toHaveLength(2);

      const receives = screen.getByRole("heading", { name: "Receives" }).parentElement as HTMLElement;
      expect(within(receives).getByText(/^Unsubscribed by the person, /)).toBeTruthy();
      fireEvent.click(within(receives).getByRole("button", { name: "Unsubscribe: Welcome series" }));
      expect(client.nudge.admin.unsubscribe).toHaveBeenCalledWith({
        userId: "u1",
        scope: "welcome",
        subscribed: false,
      });
      fireEvent.click(within(receives).getByRole("button", { name: "Resubscribe: paused_search" }));
      expect(client.nudge.admin.unsubscribe).toHaveBeenLastCalledWith({
        userId: "u1",
        scope: "paused_search",
        subscribed: true,
      });
      // A sequence the config no longer has can still be resubscribed.
      fireEvent.click(within(receives).getByRole("button", { name: "Resubscribe: gone" }));
      expect(client.nudge.admin.unsubscribe).toHaveBeenLastCalledWith({
        userId: "u1",
        scope: "gone",
        subscribed: true,
      });
      await vi.waitFor(() => expect(user.mock.calls.length).toBeGreaterThan(1));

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
    find();
    fireEvent.click(await screen.findByRole("button", { name: "Unsubscribe from all" }));
    expect(unsubscribe).toHaveBeenLastCalledWith({ userId: "u1", scope: "all", subscribed: false });
    await vi.waitFor(() => expect(user).toHaveBeenCalledTimes(2));

    fireEvent.click(await screen.findByRole("button", { name: "Suppress" }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Suppress ada@example\.com\? Nothing will be sent/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Suppress" }));
    const bar = screen.getByText(/Suppress ada@example\.com\?/).parentElement as HTMLElement;
    fireEvent.click(within(bar).getByRole("button", { name: "Suppress" }));
    expect(unsubscribe).toHaveBeenLastCalledWith({ userId: "u1", scope: "suppressed", subscribed: false });
  });

  it("a suppressed person: blocked everywhere, no per-sequence action, the suppression can be lifted", async () => {
    const done = {
      ...record,
      unsubscribes: [
        { scope: "all", reason: "user", createdAt: hoursAgo(5) },
        { scope: "suppressed", reason: "bounce", createdAt: hoursAgo(4) },
      ],
    };
    const client = fakeClient({ user: vi.fn(() => ok(done)) });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="people" />);
    find();
    expect(await screen.findAllByText("Blocked, address suppressed")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Unsubscribe from all" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Suppress" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Unsubscribe:/ })).toBeNull();
    // Lifting asks first, like suppressing: writing again to a refused address hurts the sender's reputation.
    fireEvent.click(screen.getByRole("button", { name: "Lift suppression" }));
    expect(client.nudge.admin.unsubscribe).not.toHaveBeenCalled();
    const bar = screen.getByText(/^Lift the suppression of ada@example\.com\?.*sender reputation\.$/)
      .parentElement as HTMLElement;
    fireEvent.click(within(bar).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText(/^Lift the suppression/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Lift suppression" }));
    fireEvent.click(
      within(screen.getByText(/^Lift the suppression/).parentElement as HTMLElement).getByRole("button", {
        name: "Lift suppression",
      }),
    );
    expect(client.nudge.admin.unsubscribe).toHaveBeenCalledWith({
      userId: "u1",
      scope: "suppressed",
      subscribed: true,
    });
  });

  it("shows the error when nobody matches", async () => {
    const user = vi.fn((_args: unknown) => Promise.resolve({ data: null, error: { message: "user not found" } }));
    render(<NudgeAdmin client={fakeClient({ user })} now={NOW} defaultTab="people" />);
    find();
    expect((await screen.findByRole("alert")).textContent).toBe("user not found");
  });
});

describe("locale", () => {
  it("relative times use Intl with the locale prop", async () => {
    const client = fakeClient({
      plan: vi.fn(() => ok({ ...emptyPlan, rows: [planRow({ dueAt: hoursAgo(3) })] })),
    });
    render(<NudgeAdmin client={client} now={NOW} defaultTab="plan" locale="fr" />);
    expect(await screen.findByText("il y a 3 heures")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Personnes" })).toBeTruthy();
  });

  it("a label and its value are joined by labelValueSeparator: a narrow no-break space before the colon in French", async () => {
    render(<NudgeAdmin client={fakeClient()} now={NOW} locale="fr" />);
    const welcome = await ledgerRow("Welcome series");
    const sent = within(welcome).getByText("Envoyés", { exact: false, normalizer: (t) => t });
    expect(sent.parentElement?.textContent).toBe("Envoyés\u202f: 40");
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
      plan: vi.fn(() =>
        Promise.resolve({ data: null, error: { message: "forbidden", code: "FORBIDDEN", status: 403 } }),
      ),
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
    await waitFor(() => expect(result.current.data).toEqual({ rows: [], total: 0, statusCounts }));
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
    // A page or status change keeps the status counts it has; reload() counts again.
    rerender({ sequence: "welcome", offset: 60, limit: 10, status: "sent" });
    await waitFor(() =>
      expect(client.nudge.admin.sends).toHaveBeenLastCalledWith({
        query: { offset: "60", limit: "10", sequence: "welcome", status: "sent", counts: "0" },
      }),
    );
    expect(result.current.data?.statusCounts).toEqual(statusCounts);
    act(() => result.current.reload());
    await waitFor(() =>
      expect(client.nudge.admin.sends).toHaveBeenLastCalledWith({
        query: { offset: "60", limit: "10", sequence: "welcome", status: "sent" },
      }),
    );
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
      failBob({ data: null, error: { message: "user not found", code: "USER_NOT_FOUND", status: 404 } }),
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
          error: { message: "this address is suppressed", code: "ADDRESS_SUPPRESSED", status: 403 },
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

  it("useNudgeEmailPreview sends sample values, locale and marks, loads again only when one changes, and tests without marks", async () => {
    const client = fakeClient();
    const { result, rerender } = renderHook(
      ({ city }) =>
        useNudgeEmailPreview(client, {
          sequence: "welcome",
          step: "5d",
          sample: { name: "Zoé", data: { city } },
          locale: "fr",
          marks: true,
          userId: undefined,
        }),
      { initialProps: { city: "Lyon" } },
    );
    await waitFor(() => expect(result.current.data?.subject).toBe("Welcome aboard"));
    expect(client.nudge.admin.preview).toHaveBeenCalledWith({
      sequence: "welcome",
      step: "5d",
      sample: { name: "Zoé", data: { city: "Lyon" } },
      locale: "fr",
      marks: true,
    });
    // A new object with the same values is the same request.
    rerender({ city: "Lyon" });
    expect(client.nudge.admin.preview).toHaveBeenCalledTimes(1);
    rerender({ city: "Nantes" });
    await waitFor(() => expect(client.nudge.admin.preview).toHaveBeenCalledTimes(2));
    await act(() => result.current.sendTest());
    expect(client.nudge.admin.testSend).toHaveBeenCalledWith({
      sequence: "welcome",
      step: "5d",
      sample: { name: "Zoé", data: { city: "Nantes" } },
      locale: "fr",
    });
  });

  it("useNudgeEmails lists every step with its sequence, under a <sequence>.<step> key", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useNudgeEmails(client));
    await waitFor(() => expect(result.current.data?.emails).toHaveLength(3));
    expect(result.current.data?.emails.map((e) => e.key)).toEqual(["welcome.5d", "welcome.10d", "paused_search.48h"]);
    expect(result.current.data?.emails[0].step.preview).toMatchObject({
      name: "Sam",
      data: { city: "Lyon", count: 3 },
    });
  });

  it("useNudgeSends suppresses a recipient by user id", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useNudgeSends(client, { status: "stuck" }));
    await waitFor(() => expect(result.current.data?.statusCounts).toEqual(statusCounts));
    expect(client.nudge.admin.sends).toHaveBeenCalledWith({ query: { status: "stuck", offset: "0", limit: "50" } });
    await act(() => result.current.suppress("u9"));
    expect(client.nudge.admin.unsubscribe).toHaveBeenCalledWith({
      userId: "u9",
      scope: "suppressed",
      subscribed: false,
    });
  });
});

describe("standalone views and unstyled", () => {
  const classes = (root: HTMLElement) =>
    [root, ...root.querySelectorAll("*")].flatMap((e) => [...e.classList]).filter((c) => c.startsWith("nudge-"));

  it("each tab renders on its own", async () => {
    const sequencesOnly = fakeClient();
    render(<NudgeSequences client={sequencesOnly} now={NOW} />);
    expect(await screen.findByText("Welcome series")).toBeTruthy();
    // Without onPreview a step has no "Preview"; with it, the click is handed over.
    fireEvent.click(screen.getByRole("button", { name: /Welcome series/ }));
    await screen.findAllByText("Welcome aboard");
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();
    cleanup();
    const onPreview = vi.fn();
    render(<NudgeSequences client={fakeClient()} now={NOW} onPreview={onPreview} />);
    fireEvent.click(await screen.findByRole("button", { name: /Welcome series/ }));
    fireEvent.click((await screen.findAllByRole("button", { name: "Preview" }))[1]);
    expect(onPreview).toHaveBeenCalledWith({ sequence: "welcome", step: "10d" });
    cleanup();
    render(<NudgePlan client={fakeClient()} now={NOW} />);
    expect(await screen.findByText("Nothing yet")).toBeTruthy();
    cleanup();
    // The views that do not need the plan never compute it.
    const sendsOnly = fakeClient();
    render(<NudgeSends client={sendsOnly} now={NOW} />);
    expect(await screen.findByRole("group", { name: "Status" })).toBeTruthy();
    expect(sendsOnly.nudge.admin.plan).not.toHaveBeenCalled();
    cleanup();
    render(<NudgeEmails client={fakeClient()} now={NOW} />);
    expect(await screen.findByTitle("Email preview")).toBeTruthy();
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
    fireEvent.click(await screen.findByRole("button", { name: /Welcome series/ }));
    await screen.findAllByText("Welcome aboard");
    fireEvent.click(screen.getByRole("tab", { name: "Emails" }));
    await screen.findByTitle("Email preview");
    fireEvent.click(screen.getByRole("tab", { name: "Sent" }));
    await screen.findByText("Nothing yet");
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
