// Real screenshots of the better-nudge UI for the README, written to docs/images/. Run with `pnpm screenshots`.
// Everything is local and fake: an in-memory PGlite database, a `send` that only returns an id, and users on
// @example.com. Nothing reads DATABASE_URL and nothing leaves the machine.
import { mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { registerHooks } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { toNodeHandler } from "better-auth/node";
import { organization } from "better-auth/plugins";
import type { DBAdapter } from "better-auth/types";
import { PGliteDialect } from "kysely-pglite-dialect";
import { chromium, type Page } from "playwright-core";
import { build } from "tsdown";
import type { NudgeOptions, Template } from "../src/types";

// src/ imports its siblings without an extension (bundler resolution): let Node's type stripping find the .ts file.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (err) {
      if (!specifier.startsWith(".") || /\.[cm]?[jt]sx?$/.test(specifier)) throw err;
      return next(`${specifier}.ts`, context);
    }
  },
});
const { escapeHtml, last, nudge, on, sequence, step } = await import("../src/index");
const { sendKey } = await import("../src/engine/evaluate");

const root = new URL("..", import.meta.url).pathname;
const outDir = join(root, "docs/images");
const SECRET = "Zq4v8XkR2pLw7Nc1Tg5Hb9Ys3Md6Fj0Ae";
const PASSWORD = "correct-horse-battery";
const DAY = 86_400_000;
const HOUR = 3_600_000;
const now = Date.now();
const ago = (days: number) => new Date(now - days * DAY);

// 1. The server: listen first, so baseURL knows its port.
const server = createServer();
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://localhost:${(server.address() as AddressInfo).port}`;

const tips: Template = ({ user, unsubscribeUrl, appUrl }) => {
  const name = user.name ?? "";
  return {
    subject: `${name ? `${name}, three` : "Three"} tips to get started with Acme`,
    html: `<div style="font:15px/1.6 system-ui,sans-serif;color:#1d1d20;max-width:520px;margin:24px auto">
<p style="font-weight:700;font-size:17px">Acme</p>
<p>${name ? `Hi ${escapeHtml(name)},` : "Hi there,"}</p>
<p>Welcome to Acme. Three things our most active members do in their first week:</p>
<ol><li>Save a search with your city and budget.</li><li>Turn on instant alerts for new listings.</li><li>Shortlist the places you like to compare them side by side.</li></ol>
<p><a href="${appUrl}" style="display:inline-block;padding:10px 16px;background:#1f1f1f;color:#fff;border-radius:8px;text-decoration:none">Open Acme</a></p>
<p style="color:#6b6b74;font-size:13px">The Acme team · <a href="${unsubscribeUrl}" style="color:#6b6b74">Unsubscribe</a></p></div>`,
    text: `${name ? `Hi ${name},` : "Hi there,"}\n\nWelcome to Acme. Save a search, turn on alerts, shortlist what you like.\n\nOpen Acme: ${appUrl}\nUnsubscribe: ${unsubscribeUrl}`,
  };
};
const firstAlert: Template = ({ unsubscribeUrl, appUrl }) => ({
  subject: "Create your first alert in 30 seconds",
  html: `<div style="font:15px/1.6 system-ui,sans-serif;max-width:520px;margin:24px auto"><p>New listings go fast. An alert tells you the minute one matches.</p><p><a href="${appUrl}/alerts/new">Create an alert</a></p><p><a href="${unsubscribeUrl}">Unsubscribe</a></p></div>`,
  text: `New listings go fast. Create an alert: ${appUrl}/alerts/new\nUnsubscribe: ${unsubscribeUrl}`,
});
const missYou: Template<{ city: string }> = ({ user, data, unsubscribeUrl, appUrl }) => {
  const city = data.city ?? "your area";
  const hi = user.name ? `Hi ${escapeHtml(user.name)},` : "Hi there,";
  return {
    subject: `New homes in ${city} since your last visit`,
    html: `<div style="font:15px/1.6 system-ui,sans-serif;color:#1d1d20;max-width:520px;margin:24px auto"><p style="font-weight:700;font-size:17px">Acme</p><p>${hi}</p><p>Your search in ${escapeHtml(city)} has been quiet for ten days. Since then, new homes came up that match your budget.</p><p>Here are the three closest to what you saved.</p><p><a href="${appUrl}/search?city=${encodeURIComponent(city)}" style="display:inline-block;padding:10px 16px;background:#1f1f1f;color:#fff;border-radius:8px;text-decoration:none">See the new homes</a></p><p style="color:#6b6b74;font-size:13px">The Acme team · <a href="${unsubscribeUrl}" style="color:#6b6b74">Unsubscribe</a></p></div>`,
    text: `${hi}\n\nNew homes came up in ${city} since you last looked: ${appUrl}/search\nUnsubscribe: ${unsubscribeUrl}`,
  };
};

const inviteTeam: Template = ({ organization, unsubscribeUrl, appUrl }) => ({
  subject: `${organization?.name ?? "Your workspace"} is ready for your team`,
  html: `<div style="font:15px/1.6 system-ui,sans-serif;max-width:520px;margin:24px auto"><p>Searches go faster with two. Invite the people you look with to ${escapeHtml(organization?.name ?? "your workspace")}.</p><p><a href="${appUrl}/team">Invite your team</a></p><p><a href="${unsubscribeUrl}">Unsubscribe</a></p></div>`,
  text: `Invite the people you look with: ${appUrl}/team\nUnsubscribe: ${unsubscribeUrl}`,
});

let lastId = 1000;
const messageId = () => {
  lastId += 1;
  return `msg_${lastId}`;
};
const options = (locale: "en" | "fr"): NudgeOptions => ({
  secret: SECRET,
  from: "Acme <hello@acme.example>",
  canReceive: () => true,
  clientEvents: ["search", "first_search"],
  unsubscribe: { locale },
  send: async ({ to }) => {
    if (to.startsWith("arthur.")) throw Object.assign(new Error("550 5.1.1 Mailbox unavailable"), { retryable: false });
    return { id: messageId() };
  },
  sequences: [
    sequence("welcome", {
      label: locale === "fr" ? "Bien démarrer" : "Getting started",
      description:
        locale === "fr"
          ? "Quelques conseils pendant vos premiers jours sur Acme."
          : "A few tips during your first days on Acme.",
      start: on("signup"),
      mode: "live",
      steps: [
        step("5d", { id: "tips", template: tips, preview: { name: "Sam" } }),
        step("10d", { id: "first-alert", template: firstAlert }),
      ],
      stopWhen: on("first_search"),
    }),
    sequence("search_paused", {
      label: locale === "fr" ? "Reprendre votre recherche" : "Come back to your search",
      description:
        locale === "fr"
          ? "Les nouvelles annonces quand votre recherche est en pause."
          : "New listings when your search has gone quiet.",
      start: last("search"),
      steps: [
        step("10d", {
          id: "miss-you",
          template: missYou as Template,
          preview: { name: "Sam", data: { city: "Lyon" } },
        }),
      ],
    }),
    sequence("invite_team", {
      scope: "organization",
      label: locale === "fr" ? "Inviter votre équipe" : "Invite your team",
      start: on("organization.created"),
      stopWhen: on("member.invited"),
      recipients: ["owner", "admin"],
      mode: "live",
      steps: [step("3d", { id: "invite", template: inviteTeam, preview: { organization: { name: "Rivera Lab" } } })],
    }),
  ],
});

const db = new PGlite();
const authOptions = (locale: "en" | "fr", basePath: string) => ({
  secret: SECRET,
  baseURL: base,
  basePath,
  database: { dialect: new PGliteDialect(db), type: "postgres" as const },
  emailAndPassword: { enabled: true },
  user: { additionalFields: { role: { type: "string" as const, required: false, input: false } } },
  plugins: [nudge(options(locale)), organization()],
});
// The tables first: Better Auth checks the schema as soon as an instance is created.
await (await getMigrations(authOptions("en", "/api/auth"))).runMigrations();
const auth = betterAuth(authOptions("en", "/api/auth"));
// The same database behind a second instance, only for the French unsubscribe page.
const authFr = betterAuth(authOptions("fr", "/api/auth-fr"));
const adapter = (await auth.$context).adapter as DBAdapter;

// 2. The data.
const people = [
  // name, signed up (days ago), verified
  ["Sam Rivera", 21, true],
  ["Camille Martin", 15.5, true],
  ["Hugo Bernard", 5.5, true],
  ["Léa Dubois", 6.2, true],
  ["Noah Petit", 5.1, true],
  ["Inès Moreau", 10.4, true],
  ["Lucas Laurent", 10.8, false],
  ["Chloé Garcia", 5.8, true],
  ["Jules Roux", 11, true],
  ["Emma Fournier", 18, true],
  ["Louis Girard", 20, true],
  ["Arthur Mercier", 6.5, true],
] as const;
const emailOf = (name: string) =>
  `${name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(" ", ".")}@example.com`;
const ids: Record<string, string> = {};
const signedUp: Record<string, Date> = {};

const addUser = async (name: string, days: number, verified: boolean) => {
  const email = emailOf(name);
  const { user } = await auth.api.signUpEmail({ body: { email, password: PASSWORD, name } });
  const createdAt = ago(days);
  await adapter.update({
    model: "user",
    where: [{ field: "id", value: user.id }],
    update: { createdAt, emailVerified: verified },
  });
  ids[name] = user.id;
  signedUp[name] = createdAt;
};
const activity = async (name: string, event: string, firstDays: number, lastDays = firstDays, data?: object) => {
  await adapter.create({
    model: "nudgeActivity",
    data: {
      key: `${ids[name]}:${event}`,
      userId: ids[name],
      event,
      firstAt: ago(firstDays),
      lastAt: ago(lastDays),
      count: firstDays === lastDays ? 1 : 7,
      lastData: data ?? null,
    },
  });
};
const unsubscribe = async (name: string, scope: string, reason: string, days: number) => {
  await adapter.create({
    model: "nudgeUnsubscribe",
    data: { key: `${ids[name]}:${scope}`, userId: ids[name], scope, reason, createdAt: ago(days) },
  });
};
// A row an earlier run left behind: welcome steps are anchored on the signup.
const pastSend = async (name: string, stepId: string, afterDays: number, subject: string, status = "sent") => {
  const anchor = signedUp[name];
  const createdAt = new Date(anchor.getTime() + afterDays * DAY + 2 * HOUR);
  await adapter.create({
    model: "nudgeSend",
    data: {
      key: sendKey("live", "welcome", stepId, ids[name], anchor),
      userId: ids[name],
      sequence: "welcome",
      step: stepId,
      anchor,
      mode: "live",
      category: "marketing",
      status,
      retryable: status === "claimed",
      to: emailOf(name),
      subject,
      providerId: status === "sent" ? messageId() : null,
      error: null,
      attempts: 1,
      createdAt,
      sentAt: status === "sent" ? createdAt : null,
    },
  });
};

for (const [name, days, verified] of people) await addUser(name, days, verified);

// Thirty days of history for the daily bars: earlier signups who got their welcome emails, and dry runs of the
// paused-search sequence. Rows only, as an earlier run would have left them.
const firsts = ["Alice", "Bruno", "Clara", "David", "Elsa", "Félix", "Gaëlle", "Henri", "Iris", "Jade"];
const lasts = ["Durand", "Lefebvre", "Moreau", "Simon", "Michel", "Garnier"];
const history: string[] = [];
for (let i = 0; i < 46; i++) {
  const name = `${firsts[i % firsts.length]} ${lasts[Math.floor(i / firsts.length) % lasts.length]}`;
  // Signed up 5.4 to 39 days ago: the day 5 email lands somewhere in the last 30 days.
  await addUser(name, 5.4 + i * 0.75 + (i % 3) * 0.2, true);
  history.push(name);
}
const historySend = async (
  name: string,
  sequenceId: string,
  stepId: string,
  afterDays: number,
  { mode = "live", status = "sent", error = null }: { mode?: string; status?: string; error?: string | null } = {},
) => {
  const anchor = signedUp[name];
  const createdAt = new Date(anchor.getTime() + afterDays * DAY + 2 * HOUR);
  if (createdAt.getTime() > now - HOUR) return;
  await adapter.create({
    model: "nudgeSend",
    data: {
      key: sendKey(mode as "live", sequenceId, stepId, ids[name], anchor),
      userId: ids[name],
      sequence: sequenceId,
      step: stepId,
      anchor,
      mode,
      category: "marketing",
      status,
      retryable: false,
      to: emailOf(name),
      subject:
        sequenceId === "welcome"
          ? `${name.split(" ")[0]}, three tips to get started with Acme`
          : "New homes in Lyon since your last visit",
      providerId: status === "sent" ? messageId() : null,
      error,
      attempts: 1,
      createdAt,
      sentAt: status === "sent" ? createdAt : null,
    },
  });
};
for (const [i, name] of history.entries()) {
  // One address in fifteen does not exist; a few people searched first and got no second email.
  await historySend(
    name,
    "welcome",
    "tips",
    5,
    i % 15 === 7 ? { status: "failed", error: "550 5.1.1 Mailbox unavailable" } : {},
  );
  if (i % 4 !== 1) await historySend(name, "welcome", "first-alert", 10);
  if (i % 3 === 0) await historySend(name, "search_paused", "miss-you", 14, { mode: "dry_run", status: "dry_run" });
}
await adapter.update({ model: "user", where: [{ field: "id", value: ids["Sam Rivera"] }], update: { role: "admin" } });

await activity("Camille Martin", "first_search", 4);
await activity("Camille Martin", "search", 4, 1, { city: "Bordeaux" });
await activity("Noah Petit", "first_search", 3);
await activity("Noah Petit", "search", 3, 0.5, { city: "Nantes" });
await activity("Emma Fournier", "first_search", 16);
await activity("Emma Fournier", "search", 16, 10.5, { city: "Lyon" });
await activity("Louis Girard", "first_search", 19);
await activity("Louis Girard", "search", 19, 11.2, { city: "Lille" });
await activity("Sam Rivera", "first_search", 20);
await activity("Sam Rivera", "search", 20, 2, { city: "Paris" });

await pastSend("Camille Martin", "tips", 5, "Camille, three tips to get started with Acme");
await pastSend("Camille Martin", "first-alert", 10, "Create your first alert in 30 seconds");
await pastSend("Inès Moreau", "tips", 5, "Inès, three tips to get started with Acme");
await pastSend("Jules Roux", "tips", 5, "Jules, three tips to get started with Acme");
await pastSend("Emma Fournier", "tips", 5, "Emma, three tips to get started with Acme");
await pastSend("Louis Girard", "tips", 5, "Louis, three tips to get started with Acme");
await pastSend("Louis Girard", "first-alert", 10, "Create your first alert in 30 seconds");
// A run that died mid-send three hours ago: claimed, never finished, shown as stuck.
await adapter.create({
  model: "nudgeSend",
  data: {
    key: sendKey("live", "welcome", "tips", ids["Léa Dubois"], signedUp["Léa Dubois"]),
    userId: ids["Léa Dubois"],
    sequence: "welcome",
    step: "tips",
    anchor: signedUp["Léa Dubois"],
    mode: "live",
    category: "marketing",
    status: "claimed",
    retryable: true,
    to: emailOf("Léa Dubois"),
    subject: "",
    attempts: 1,
    createdAt: new Date(now - 3 * HOUR),
  },
});

await unsubscribe("Camille Martin", "search_paused", "user", 3);
await unsubscribe("Chloé Garcia", "all", "one_click", 1);
await unsubscribe("Jules Roux", "suppressed", "bounce", 2);

// A workspace created 3 days and a half ago, nobody invited: this run emails its owner.
const workspace = async (name: string, owner: string, days: number) => {
  const org = await auth.api.createOrganization({
    body: { name, slug: name.toLowerCase().replace(/ /g, "-"), userId: ids[owner] },
  });
  await adapter.update({
    model: "organization",
    where: [{ field: "id", value: org.id }],
    update: { createdAt: ago(days) },
  });
};
await workspace("Rivera Lab", "Sam Rivera", 3.5);

// One run: welcome and invite_team are live, search_paused records dry runs.
const report = await auth.api.nudgeRun();
console.log("run:", JSON.stringify(report.perSequence));

// What the next run would do: a few people who became due after this one.
await addUser("Nina Lambert", 5.05, true);
await addUser("Théo Bonnet", 10.2, true);
await addUser("Paul Fontaine", 19, true);
await activity("Paul Fontaine", "first_search", 18.5);
await activity("Paul Fontaine", "search", 18.5, 10.05, { city: "Toulouse" });
await workspace("Fontaine Studio", "Paul Fontaine", 3.05);

// 3. The page and the bundle.
const bundleDir = await mkdtemp(join(tmpdir(), "nudge-shots-"));
await build({
  config: false,
  entry: { app: join(root, "scripts/screenshots-client.tsx") },
  outDir: bundleDir,
  platform: "browser",
  format: "esm",
  dts: false,
  deps: { alwaysBundle: [/.*/] },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  outExtensions: () => ({ js: ".js" }),
  minify: true,
  // Only errors: the "use client" directive warning of src/react is expected in a bundle.
  logLevel: "error",
});
const files: Record<string, { type: string; body: Buffer }> = {
  "/app.js": { type: "text/javascript", body: await readFile(join(bundleDir, "app.js")) },
  "/styles.css": { type: "text/css", body: await readFile(join(root, "src/react/styles.css")) },
  "/": {
    type: "text/html",
    body: Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Acme admin</title>
<link rel="stylesheet" href="/styles.css"><style>
:root{color-scheme:light dark}
body{margin:0;color:var(--nudge-fg);font:14px/1.45 Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.shot{width:var(--shot-width,900px)}.shot--narrow{width:480px}
.card{background:var(--nudge-bg);border:1px solid var(--nudge-border);border-radius:12px;padding:20px 24px 8px}
.card h1{margin:0 0 4px;font-size:16px;font-weight:600}
</style></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`),
  },
};
const handleEn = toNodeHandler(auth);
const handleFr = toNodeHandler(authFr);
const send = (res: ServerResponse, file: { type: string; body: Buffer }) => {
  res.writeHead(200, { "content-type": `${file.type}; charset=utf-8` });
  res.end(file.body);
};
server.on("request", (req, res) => {
  const path = new URL(req.url ?? "/", base).pathname;
  if (path.startsWith("/api/auth-fr/")) return void handleFr(req, res);
  if (path.startsWith("/api/auth/")) return void handleEn(req, res);
  const file = files[path];
  if (file) return send(res, file);
  res.writeHead(404).end();
});

// 4. The screenshots.
await mkdir(outDir, { recursive: true });
const browser = await chromium.launch();
const written: string[] = [];

const open = async (colorScheme: "light" | "dark", who?: string) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    deviceScaleFactor: 2,
    colorScheme,
    baseURL: base,
  });
  if (who) {
    const res = await context.request.post("/api/auth/sign-in/email", {
      data: { email: emailOf(who), password: PASSWORD },
      headers: { origin: base },
    });
    if (!res.ok()) throw new Error(`sign in as ${who}: ${res.status()} ${await res.text()}`);
  }
  const page = await context.newPage();
  page.on("pageerror", (err) => console.error("page error:", err.message));
  return page;
};
const settled = async (page: Page, selector: string) => {
  await page.waitForSelector(selector);
  await page.waitForFunction(() => !document.body.textContent?.includes("Loading…"));
  const error = await page.$(".nudge-note--error");
  if (error) throw new Error(`error on the page: ${await error.textContent()}`);
};
// The element alone, on a transparent page: its rounded corners sit on GitHub's light or dark page, no bezel.
const capture = async (page: Page, name: string, selector = "#shot > *") => {
  const path = join(outDir, name);
  await page.locator(selector).first().screenshot({ path, animations: "disabled", omitBackground: true });
  written.push(path);
};
const width = (page: Page, px: number) =>
  page.evaluate((w) => document.documentElement.style.setProperty("--shot-width", `${w}px`), px);

try {
  for (const scheme of ["light", "dark"] as const) {
    const dark = scheme === "dark" ? "-dark" : "";
    const page = await open(scheme, "Sam Rivera");
    await page.goto("/?nudgeTab=sequences");
    await width(page, 1200);
    await settled(page, ".nudge-ledger-item");
    await page.waitForSelector(".nudge-head-due");
    await capture(page, `admin-sequences${dark}.png`);
    if (!dark) {
      await page.getByRole("button", { name: /Getting started/ }).click();
      await page.waitForFunction(
        () =>
          document.querySelectorAll(".nudge-step-subject").length > 0 &&
          [...document.querySelectorAll(".nudge-step-subject")].every((e) => e.textContent !== "…"),
      );
      const slots = page.locator(".nudge-ledger-item").first().locator(".nudge-spark-slot");
      await slots.nth(26).hover();
      await capture(page, "admin-sequences-open.png");
    }
    await page.goto("/?nudgeTab=emails&email=search_paused.miss-you");
    await width(page, 1200);
    await settled(page, "iframe.nudge-frame");
    await page.waitForTimeout(400);
    await capture(page, `admin-emails${dark}.png`);
    if (!dark) {
      await page.getByRole("button", { name: "Variables" }).click();
      await page.waitForTimeout(400);
      await capture(page, "admin-emails-variables.png");
    }
    await page.context().close();
  }

  const admin = await open("light", "Sam Rivera");
  await admin.goto("/?nudgeTab=plan");
  await width(admin, 1100);
  await settled(admin, ".nudge-table");
  await capture(admin, "admin-plan.png");
  await admin.goto("/?nudgeTab=sends");
  await width(admin, 1200);
  await settled(admin, ".nudge-send");
  await admin.locator(".nudge-send", { hasText: "Failed" }).first().click();
  await settled(admin, ".nudge-detail");
  await admin.mouse.move(0, 0);
  // The first days only: a page of 50 sends is far taller than the README needs.
  const box = await admin.locator("#shot > *").first().boundingBox();
  if (!box) throw new Error("no admin on the sent page");
  const sentPath = join(outDir, "admin-sent.png");
  await admin.screenshot({ path: sentPath, clip: { ...box, height: Math.min(box.height, 900) }, omitBackground: true });
  written.push(sentPath);
  await admin.goto("/?nudgeTab=people");
  await width(admin, 1100);
  await settled(admin, ".nudge-input");
  await admin.fill(".nudge-input", emailOf("Camille Martin"));
  await admin.getByRole("button", { name: "Find" }).click();
  await settled(admin, ".nudge-columns");
  await capture(admin, "admin-people.png");
  await admin.context().close();

  const member = await open("light", "Camille Martin");
  await member.goto("/?view=preferences");
  await settled(member, ".nudge-pref");
  await capture(member, "preferences.png", ".card");
  await member.context().close();

  // The built-in page, for someone who has unsubscribed from nothing yet.
  const { signUnsubscribe } = await import("../src/unsubscribe");
  const token = encodeURIComponent(await signUnsubscribe(SECRET, ids["Hugo Bernard"], "welcome"));
  for (const [prefix, name, scheme] of [
    ["/api/auth", "unsubscribe-page.png", "light"],
    ["/api/auth", "unsubscribe-page-dark.png", "dark"],
    ["/api/auth-fr", "unsubscribe-page-fr.png", "light"],
  ] as const) {
    const page = await open(scheme);
    await page.setViewportSize({ width: 640, height: 900 });
    await page.goto(`${prefix}/nudge/unsubscribe?t=${token}`);
    // The card alone: the page's own grey around it would be a box in a box.
    await page.addStyleTag({ content: "body{background:transparent}" });
    await capture(page, name, "main");
    await page.context().close();
  }

  for (const path of written) console.log(`${path} (${Math.round((await stat(path)).size / 1024)} KB)`);
} finally {
  await browser.close();
  server.close();
  await db.close();
  await rm(bundleDir, { recursive: true, force: true });
}
