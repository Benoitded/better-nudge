// The engine benchmark: a real Better Auth with better-nudge and the organization plugin, on PGlite or node:sqlite,
// seeded with a realistic base, then one cold run, one warm run right after, and the admin endpoints. Run with
// `pnpm bench` (not part of `pnpm test`). Everything is local: in-memory databases, a `send` that resolves at once.
//
//   pnpm bench                                  PGlite, 10k and 100k users, with and without the user.createdAt index
//   pnpm bench --db=sqlite                      the same on node:sqlite
//   pnpm bench --users=300000                   one scale
//   pnpm bench --no-user-index                  without the index on user.createdAt
//   pnpm bench --latency=1                      1 ms added to each adapter call, as a network round trip would
//   pnpm bench --closed-window                  a send window that excludes the current hour
//   pnpm bench --detail                         also list the calls by store function
//
// Each configuration runs in its own child process (`--child`), so its memory peak is its own.
import { spawnSync } from "node:child_process";
import { registerHooks } from "node:module";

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

const DAY = 86_400_000;
const args = new Map(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"] as const;
  }),
);
const db = args.get("db") === "sqlite" ? "sqlite" : "pg";
/** Milliseconds added to each adapter call (`--latency=1`): a round trip to a database over the network. */
const latency = Number(args.get("latency") ?? 0);

/** One configuration's measurements, as the child prints them. */
interface Result {
  db: string;
  users: number;
  userIndex: boolean;
  seedMs: number;
  counts: Record<string, number>;
  runs: Array<RunStats & { name: string }>;
  admin: Record<string, { ms: number; calls: number }>;
}
interface RunStats {
  ms: number;
  calls: number;
  byPhase: Record<string, { calls: number; ms: number; rows: number }>;
  byLabel: Record<string, { calls: number; ms: number; rows: number }>;
  rssPeakMb: number;
  heapPeakMb: number;
  evaluated: number;
  scanned: number;
  sent: number;
  skipped: Record<string, number>;
  /** Calls of the welcome sequence's stillEligible. */
  callbacks?: number;
}

function print(rs: Result[]) {
  const os = require_os();
  const lines: string[] = [];
  const add = (s = "") => lines.push(s);
  add(
    `Machine: ${os.cpu}, ${os.mem} GB, ${os.platform}; Node ${process.version}; database: ${db === "pg" ? "PGlite (in-memory Postgres, wasm)" : "node:sqlite (in-memory)"}${latency ? `; ${latency} ms added to each adapter call` : ""}`,
  );
  add();
  add(
    "| users | createdAt index | run | wall ms | adapter calls | due rows | scanned | sent | callbacks | RSS peak MB | heap peak MB |",
  );
  add("|---:|:---:|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of rs)
    for (const run of r.runs)
      add(
        `| ${r.users.toLocaleString("en-US")} | ${r.userIndex ? "yes" : "no"} | ${run.name} | ${Math.round(run.ms)} | ${run.calls} | ${run.evaluated} | ${run.scanned} | ${run.sent} | ${run.callbacks ?? 0} | ${run.rssPeakMb} | ${run.heapPeakMb} |`,
      );
  add();
  add("Database time by phase (sum of adapter call durations; calls run in parallel are counted each):");
  add();
  add("| users | index | run | phase | calls | ms | rows read |");
  add("|---:|:---:|---|---|---:|---:|---:|");
  for (const r of rs)
    for (const run of r.runs)
      for (const [phase, s] of Object.entries(run.byPhase))
        add(
          `| ${r.users.toLocaleString("en-US")} | ${r.userIndex ? "yes" : "no"} | ${run.name} | ${phase} | ${s.calls} | ${Math.round(s.ms)} | ${s.rows} |`,
        );
  add();
  add("Admin endpoints (after both runs):");
  add();
  add("| users | index | endpoint | ms | adapter calls |");
  add("|---:|:---:|---|---:|---:|");
  for (const r of rs)
    for (const [name, s] of Object.entries(r.admin))
      add(
        `| ${r.users.toLocaleString("en-US")} | ${r.userIndex ? "yes" : "no"} | ${name} | ${Math.round(s.ms)} | ${s.calls} |`,
      );
  add();
  add("Seeded rows:");
  add();
  for (const r of rs)
    add(
      `- ${r.users.toLocaleString("en-US")} users (seeded in ${Math.round(r.seedMs / 1000)} s): ${JSON.stringify(r.counts)}`,
    );
  if (args.has("detail")) {
    add();
    add("Calls by store function (`@check` when made from the per-row checks):");
    for (const r of rs)
      for (const run of r.runs) {
        add();
        add(`${r.users} users, index ${r.userIndex ? "on" : "off"}, ${run.name}:`);
        for (const [label, s] of Object.entries(run.byLabel).sort((a, b) => b[1].ms - a[1].ms))
          add(`  ${label}: ${s.calls} calls, ${Math.round(s.ms)} ms, ${s.rows} rows`);
      }
  }
  console.log(lines.join("\n"));
}

function require_os() {
  const { cpus, totalmem, platform, release } = process.getBuiltinModule("node:os");
  return {
    cpu: cpus()[0]?.model ?? "unknown CPU",
    mem: Math.round(totalmem() / 2 ** 30),
    platform: `${platform()} ${release()}`,
  };
}

/**
 * One configuration in this process: build, seed, run twice, call the admin endpoints.
 * @param users - How many users to seed.
 * @param userIndex - Keep the index on user.createdAt.
 * @returns The measurements.
 */
async function child(users: number, userIndex: boolean): Promise<Result> {
  const { betterAuth } = await import("better-auth");
  const { getMigrations } = await import("better-auth/db/migration");
  const { organization } = await import("better-auth/plugins");
  const { last, nudge, on, sequence, step } = await import("../src/index");
  type Options = Parameters<typeof nudge>[0];

  // Quiet: the run's JSON report and Better Auth's warnings would drown the output.
  console.info = () => {};
  console.warn = () => {};

  const template = () => ({ subject: "Hello", text: "Hello", html: "<p>Hello</p>" });
  // A project callback that costs nothing: only its calls are counted.
  let callbacks = 0;
  const stillEligible = () => {
    callbacks++;
    return true;
  };
  // --closed-window: a send window that excludes the current hour, so every due row ends outside_hours.
  const hour = new Date().getUTCHours();
  const closed = args.has("closed-window")
    ? { sendWindow: { from: (hour + 1) % 24, to: (hour + 2) % 24, defaultTimeZone: "UTC" } }
    : {};
  const options: Options = {
    secret: "bench-secret-bench-secret-bench-secret",
    from: "bench@example.com",
    canReceive: () => true,
    send: async () => ({ id: "x" }),
    maxPerRun: 10_000_000,
    dailyBudget: 10,
    maxRunMs: 3_600_000,
    retention: "180d",
    ...closed,
    sequences: [
      sequence("welcome", {
        start: on("signup"),
        stopWhen: on("first_search"),
        stillEligible,
        mode: "live",
        steps: [step("5d", { id: "tips", template }), step("10d", { id: "first-alert", template })],
      }),
      sequence("comeback", { start: last("search"), mode: "live", steps: [step("10d", { id: "miss-you", template })] }),
      sequence("org-onboarding", {
        scope: "organization",
        start: on("organization.created"),
        mode: "live",
        steps: [step("3d", { id: "invite", template })],
      }),
    ],
  };
  const extra = {
    secret: "bench-secret-bench-secret-bench-secret",
    baseURL: "http://localhost:3000",
    emailAndPassword: { enabled: true },
    user: { additionalFields: { role: { type: "string" as const, required: false } } },
    plugins: [nudge(options), organization()],
  };

  let raw: { exec(sql: string): Promise<void> | void; insert(table: string, rows: Row[]): Promise<void> | void };
  let auth: ReturnType<typeof betterAuth>;
  if (db === "pg") {
    const { PGlite } = await import("@electric-sql/pglite");
    const { PGliteDialect } = await import("kysely-pglite-dialect");
    const pg = new PGlite();
    auth = betterAuth({ ...extra, database: { dialect: new PGliteDialect(pg), type: "postgres" } });
    raw = {
      exec: async (sql) => void (await pg.exec(sql)),
      insert: async (table, rows) => {
        for (let i = 0; i < rows.length; i += 1000) await pg.exec(insertSql(table, rows.slice(i, i + 1000), "pg"));
      },
    };
  } else {
    const { DatabaseSync } = await import("node:sqlite");
    const lite = new DatabaseSync(":memory:");
    auth = betterAuth({ ...extra, database: lite });
    raw = {
      exec: (sql) => lite.exec(sql),
      insert: (table, rows) => {
        if (!rows.length) return;
        const cols = Object.keys(rows[0]);
        const stmt = lite.prepare(
          `insert into "${table}" (${cols.map((c) => `"${c}"`).join(",")}) values (${cols.map(() => "?").join(",")})`,
        );
        lite.exec("begin");
        for (const r of rows) stmt.run(...cols.map((c) => sqliteValue(r[c])));
        lite.exec("commit");
      },
    };
  }
  await (await getMigrations(auth.options)).runMigrations();
  // The plugin leaves Better Auth's user table alone: the bench adds the index the README asks for, as a project would.
  if (userIndex) await raw.exec(`create index "user_createdAt_idx" on "user" ("createdAt")`);

  const now = Date.now();
  const seedStart = performance.now();
  const counts = await seed(raw, users, now);
  if (db === "pg") await raw.exec("analyze");
  const seedMs = performance.now() - seedStart;

  const ctx = await auth.$context;
  const stats = instrument(ctx.adapter as unknown as Record<string, unknown>);

  // The admin, signed up through Better Auth, then given the role.
  const signed = await auth.api.signUpEmail({
    body: { email: "admin@example.com", password: "password-1234", name: "Admin" },
    returnHeaders: true,
  });
  await ctx.adapter.update({
    model: "user",
    where: [{ field: "id", value: signed.response.user.id }],
    update: { role: "admin" },
  });
  const cookie = signed.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  const headers = new Headers({ cookie, origin: "http://localhost:3000" });

  const api = auth.api as unknown as Record<string, (a?: unknown) => Promise<Record<string, unknown>>>;
  const runs: Result["runs"] = [];
  for (const name of ["cold", "warm"]) {
    callbacks = 0;
    const m = await measure(stats, () => api.nudgeRun());
    const report = m.value as {
      perSequence: Record<string, { sent: number; dryRun: number; failed: number; skipped: Record<string, number> }>;
    };
    const skipped: Record<string, number> = {};
    let sent = 0;
    let evaluated = 0;
    for (const s of Object.values(report.perSequence)) {
      sent += s.sent;
      evaluated += s.sent + s.dryRun + s.failed;
      for (const [k, v] of Object.entries(s.skipped)) {
        skipped[k] = (skipped[k] ?? 0) + v;
        evaluated += v;
      }
    }
    if (args.has("detail")) process.stderr.write(`${name}: ${JSON.stringify(report.perSequence)}\n`);
    runs.push({ name, ...m.stats, evaluated, sent, skipped, callbacks });
  }
  const admin: Result["admin"] = {};
  for (const [name, call] of [
    ["GET /nudge/admin/sequences", () => api.nudgeAdminSequences({ headers })],
    ["GET /nudge/admin/plan", () => api.nudgeAdminPlan({ headers })],
    ["GET /nudge/admin/sends", () => api.nudgeAdminSends({ headers, query: {} })],
  ] as const) {
    const m = await measure(stats, call);
    admin[name] = { ms: Math.round(m.stats.ms), calls: m.stats.calls };
  }
  return { db, users, userIndex, seedMs, counts, runs, admin };
}

type Row = Record<string, string | number | boolean | Date | null>;

/** A deterministic random number in [0, 1): the same base every run. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeds the base: users over 400 days (90% verified), `search` and `first_search` activity on 40% of them, 2%
 * unsubscribed, 0.2% suppressed, one organization per 50 users with an owner and a member, about 5% of users in
 * historical send rows over 400 days, and a quarter of the welcome emails due now already sent.
 * @returns The number of rows per table.
 */
async function seed(raw: { insert(table: string, rows: Row[]): Promise<void> | void }, n: number, now: number) {
  const random = rng(42);
  const id = () => crypto.randomUUID().replaceAll("-", "");
  const at = (t: number) => new Date(Math.floor(t / 1000) * 1000);
  const users: Row[] = [];
  const activity: Row[] = [];
  const unsubscribes: Row[] = [];
  for (let i = 0; i < n; i++) {
    const uid = id();
    const created = at(now - random() * 400 * DAY);
    users.push({
      id: uid,
      name: `User ${i}`,
      email: `u${i}@example.com`,
      emailVerified: random() < 0.9,
      image: null,
      createdAt: created,
      updatedAt: created,
      role: null,
    });
    if (random() < 0.4) {
      const first = at(created.getTime() + random() * (now - created.getTime()) * 0.3);
      const lastAt = at(first.getTime() + random() * (now - first.getTime()));
      const count = 1 + Math.floor(random() * 20);
      activity.push(
        {
          id: id(),
          key: `${uid}:search`,
          userId: uid,
          organizationId: null,
          event: "search",
          firstAt: first,
          lastAt,
          count,
          lastData: null,
        },
        {
          id: id(),
          key: `${uid}:first_search`,
          userId: uid,
          organizationId: null,
          event: "first_search",
          firstAt: first,
          lastAt: first,
          count: 1,
          lastData: null,
        },
      );
    }
    const u = random();
    const scope = u < 0.015 ? "all" : u < 0.02 ? "welcome" : u < 0.022 ? "suppressed" : null;
    if (scope)
      unsubscribes.push({
        id: id(),
        key: `${uid}:${scope}`,
        userId: uid,
        scope,
        reason: "user",
        createdAt: at(now - random() * 100 * DAY),
      });
  }
  const orgs: Row[] = [];
  const members: Row[] = [];
  for (let i = 0; i < Math.floor(n / 50); i++) {
    const oid = id();
    const created = at(now - random() * 400 * DAY);
    orgs.push({ id: oid, name: `Org ${i}`, slug: `org-${i}`, logo: null, createdAt: created, metadata: null });
    for (const role of ["owner", "member"]) {
      const user = users[Math.floor(random() * n)];
      members.push({ id: id(), organizationId: oid, userId: user.id, role, createdAt: created });
    }
  }
  const sends: Row[] = [];
  const send = (userId: string, sequence: string, step: string, anchor: Date, createdAt: Date, status: string) =>
    sends.push({
      id: id(),
      key: `live:${sequence}:${step}:${userId}:${Math.floor(anchor.getTime() / 1000)}`,
      userId,
      organizationId: null,
      sequence,
      step,
      anchor,
      mode: "live",
      category: "marketing",
      status,
      retryable: false,
      to: "x@example.com",
      subject: "Hello",
      providerId: status === "sent" ? "x" : null,
      error: status === "failed" ? "refused" : null,
      attempts: 1,
      createdAt,
      sentAt: status === "sent" ? createdAt : null,
    });
  // History: about 5% of users got the first welcome email when it was due, over the last 400 days (older than 180
  // days: purged by retention). Only users old enough for it to be out of the scan window.
  for (let i = 0; i < Math.floor(n / 20); i++) {
    const user = users[Math.floor(random() * n)];
    const anchor = user.createdAt as Date;
    if (now - anchor.getTime() < 18 * DAY) continue;
    const r = random();
    send(
      String(user.id),
      "welcome",
      "tips",
      anchor,
      at(anchor.getTime() + 5 * DAY + random() * DAY),
      r < 0.9 ? "sent" : r < 0.95 ? "failed" : "dry_run",
    );
  }
  // A quarter of the welcome emails due now went out with an earlier run, a day ago at most.
  for (const user of users) {
    const age = now - (user.createdAt as Date).getTime();
    const stepId =
      age >= 10 * DAY && age <= 12 * DAY ? "first-alert" : age >= 5 * DAY && age <= 7 * DAY ? "tips" : null;
    if (stepId && random() < 0.25)
      send(String(user.id), "welcome", stepId, user.createdAt as Date, at(now - random() * DAY), "sent");
  }
  // Each key once: two history rows may pick the same user.
  const unique = [...new Map(sends.map((s) => [s.key, s])).values()];
  await raw.insert("user", users);
  await raw.insert("nudgeActivity", activity);
  await raw.insert("nudgeUnsubscribe", unsubscribes);
  await raw.insert("organization", orgs);
  await raw.insert("member", members);
  await raw.insert("nudgeSend", unique);
  return {
    user: users.length,
    nudgeActivity: activity.length,
    nudgeUnsubscribe: unsubscribes.length,
    organization: orgs.length,
    member: members.length,
    nudgeSend: unique.length,
  };
}

function insertSql(table: string, rows: Row[], _: "pg") {
  const cols = Object.keys(rows[0]);
  const lit = (v: Row[string]) =>
    v === null
      ? "null"
      : v instanceof Date
        ? `'${v.toISOString()}'`
        : typeof v === "string"
          ? `'${v.replaceAll("'", "''")}'`
          : String(v);
  return `insert into "${table}" (${cols.map((c) => `"${c}"`).join(",")}) values ${rows
    .map((r) => `(${cols.map((c) => lit(r[c])).join(",")})`)
    .join(",")}`;
}

const sqliteValue = (v: Row[string]) =>
  v instanceof Date ? v.toISOString() : typeof v === "boolean" ? (v ? 1 : 0) : v;

/** What each store function belongs to. A function called from the per-row checks is tagged `@check`. */
const PHASES: Record<string, string> = {
  listUsersCreated: "scan",
  listActivity: "scan",
  listOrganizationsCreated: "scan",
  getModes: "scan",
  findSends: "page batch",
  getUsers: "page batch",
  unsubscribedScopes: "page batch",
  getOrganizations: "page batch",
  listMembers: "page batch",
  claimSend: "claim, send, finish",
  findSend: "claim, send, finish",
  finishSend: "claim, send, finish",
  countStuck: "housekeeping",
  purgeSends: "housekeeping",
  acquireLock: "lock",
  refreshLock: "lock",
  releaseLock: "lock",
};

/**
 * Wraps the adapter's methods in place: each call is counted, timed and tagged with the store function that made it.
 * @param adapter - The Better Auth adapter of the instance.
 * @returns The live counters.
 */
function instrument(adapter: Record<string, unknown>) {
  const byLabel = new Map<string, { calls: number; ms: number; rows: number }>();
  Error.stackTraceLimit = 40;
  for (const m of [
    "create",
    "findOne",
    "findMany",
    "count",
    "update",
    "updateMany",
    "delete",
    "deleteMany",
    "incrementOne",
  ]) {
    const original = (adapter[m] as (...a: unknown[]) => Promise<unknown>).bind(adapter);
    adapter[m] = async (...a: unknown[]) => {
      const stack = new Error().stack ?? "";
      // The outermost store function: getUsers, not the findIn helper it calls.
      const frames = [...stack.matchAll(/at (?:async )?(?:Object\.)?(\w+) \([^)]*src\/store\.ts/g)];
      const store = frames.at(-1)?.[1] ?? "other";
      // The checks: check(), recheck() and the chunk reads they use (readBatch, readFresh).
      const fromCheck = /at (?:async )?(?:check|recheck|readBatch|readFresh) \(/.test(stack);
      const label = `${store}${fromCheck ? "@check" : ""}`;
      const t = performance.now();
      // A network round trip, which an in-process database does not have.
      if (latency) await new Promise((r) => setTimeout(r, latency));
      const value = await original(...a);
      const s = byLabel.get(label) ?? { calls: 0, ms: 0, rows: 0 };
      s.calls++;
      s.ms += performance.now() - t;
      s.rows += Array.isArray(value) ? value.length : 0;
      byLabel.set(label, s);
      return value;
    };
  }
  return byLabel;
}

/**
 * Runs one call and measures it: wall time, adapter calls by phase, memory peaks.
 * @param stats - The counters of `instrument`.
 * @param f - The call.
 * @returns Its value and the measurements.
 */
async function measure<T>(stats: ReturnType<typeof instrument>, f: () => Promise<T>) {
  (globalThis as { gc?: () => void }).gc?.();
  stats.clear();
  let rss = 0;
  let heap = 0;
  const sample = () => {
    const m = process.memoryUsage();
    rss = Math.max(rss, m.rss);
    heap = Math.max(heap, m.heapUsed);
  };
  sample();
  const timer = setInterval(sample, 10);
  const t = performance.now();
  const value = await f();
  const ms = performance.now() - t;
  clearInterval(timer);
  sample();
  const byLabel = Object.fromEntries(stats);
  const byPhase: RunStats["byPhase"] = {};
  let calls = 0;
  let scanned = 0;
  for (const [label, s] of stats) {
    const [fn, check] = label.split("@");
    const phase = check ? "row checks" : (PHASES[fn] ?? "other");
    const p = byPhase[phase] ?? { calls: 0, ms: 0, rows: 0 };
    p.calls += s.calls;
    p.ms += s.ms;
    p.rows += s.rows;
    byPhase[phase] = p;
    calls += s.calls;
    if (fn.startsWith("list") && PHASES[fn] === "scan") scanned += s.rows;
  }
  const mb = (b: number) => Math.round(b / 2 ** 20);
  return { value, stats: { ms, calls, byPhase, byLabel, rssPeakMb: mb(rss), heapPeakMb: mb(heap), scanned } };
}

// Last: the functions and constants above must be initialized before the top-level awaits use them.
if (args.has("child")) {
  const result = await child(Number(args.get("users")), args.get("user-index") !== "false");
  process.stdout.write(`\n${JSON.stringify(result)}\n`);
  process.exit(0);
}

// The parent: one child per configuration, then the tables.
const scales = (args.get("users") ?? "10000,100000").split(",").map(Number);
const indexModes = args.has("no-user-index") ? [false] : args.has("users") ? [true] : [true, false];
const results: Result[] = [];
for (const users of scales) {
  for (const userIndex of indexModes) {
    // The index comparison is shown at the largest scale only.
    if (!userIndex && indexModes.length > 1 && users !== Math.max(...scales)) continue;
    process.stderr.write(`[bench] ${db} ${users} users, user.createdAt index ${userIndex ? "on" : "off"}...\n`);
    const out = spawnSync(
      process.execPath,
      [
        "--expose-gc",
        new URL(import.meta.url).pathname,
        "--child",
        `--db=${db}`,
        `--users=${users}`,
        `--user-index=${userIndex}`,
        `--latency=${latency}`,
        ...(args.has("closed-window") ? ["--closed-window"] : []),
      ],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"] },
    );
    const line = out.stdout.trim().split("\n").pop() ?? "";
    if (out.status !== 0 || !line.startsWith("{")) {
      process.stderr.write(`[bench] child failed (${out.status})\n${out.stdout.slice(-2000)}\n`);
      process.exit(1);
    }
    results.push(JSON.parse(line) as Result);
  }
}
print(results);
