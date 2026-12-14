import { renderTemplate, TimeoutError, withTimeout } from "../render";
import { type Store, stuckBefore } from "../store";
import type { NudgeUser, Plan, RunReport, SequenceReport } from "../types";
import { signUnsubscribe, unsubscribeUrl } from "../unsubscribe";
import { type Evaluated, errorText, evaluate, type Resolved } from "./evaluate";

type RunOptions = Resolved & { basePath: string };
type Outcome = "already_sent" | "duplicate" | "sent" | "dryRun" | "failed";

/**
 * Claims, renders and (in live mode) sends one evaluated row with no skip, then records how it ended.
 * When in doubt the email is dropped rather than sent twice: only a send that throws stays retryable.
 * @param store - The store.
 * @param opts - The run options.
 * @param e - The evaluated row (skip null, so it has a user with an email).
 * @param now - The run time, used as sentAt so the daily budget counts this run's sends.
 * @returns How the row ended; "already_sent" when another run holds the key, "duplicate" when the claim found a
 * twin row (no unique index on the key: nothing is sent).
 */
async function deliver(store: Store, opts: RunOptions, e: Evaluated, now: Date): Promise<Outcome> {
  const { seq, candidate, stepIndex, key, mode } = e;
  const user = e.user as NudgeUser;
  const step = seq.steps[stepIndex];
  const to = opts.testRecipient ?? user.email;
  const claimed = await store.claimSend({
    key,
    userId: user.id,
    organizationId: candidate.organizationId ?? null,
    ref: candidate.ref ?? null,
    sequence: seq.id,
    step: step.id,
    anchor: candidate.anchor,
    mode,
    category: step.category,
    status: "claimed",
    to,
    subject: "",
  });
  if (claimed === "taken") return "already_sent";
  if (claimed === "duplicate") return "duplicate";
  const fail = async (err: unknown, retryable: boolean, subject?: string): Promise<Outcome> => {
    await store.finishSend(key, { status: "failed", retryable, error: errorText(err), subject, to });
    return "failed";
  };

  const unsubscribe =
    step.category === "marketing"
      ? unsubscribeUrl(opts.appUrl, opts.basePath, await signUnsubscribe(opts.secret, user.id, seq.id))
      : undefined;
  let email: Awaited<ReturnType<typeof renderTemplate>>;
  try {
    const controller = new AbortController();
    const rendering = renderTemplate(
      step,
      {
        user,
        ...(e.organization ? { organization: e.organization } : {}),
        data: candidate.data ?? {},
        sequence: seq.id,
        step: step.id,
        anchor: candidate.anchor,
        locale: opts.locale?.(user),
        unsubscribeUrl: unsubscribe,
        appUrl: opts.appUrl,
        signal: controller.signal,
      },
      opts.render,
    );
    email = await withTimeout(rendering, opts.callbackTimeoutMs, "template timed out", controller);
  } catch (err) {
    // A broken template will not fix itself on a retry.
    return fail(err, false);
  }
  if (mode === "dry_run") {
    await store.finishSend(key, { status: "dry_run", subject: email.subject, to });
    return "dryRun";
  }

  const headers: Record<string, string> = unsubscribe
    ? { "List-Unsubscribe": `<${unsubscribe}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" }
    : {};
  let result: Awaited<ReturnType<RunOptions["send"]>>;
  const sending = new AbortController();
  try {
    result = await withTimeout(
      // from and to last: a stray field in the template's result must not bypass testRecipient.
      opts.send({ ...email, from: opts.from, to, headers, idempotencyKey: key }, { signal: sending.signal }),
      opts.sendTimeoutMs,
      "send timed out",
      sending,
    );
  } catch (err) {
    // After a timeout the email may have left, so it is never retried; nor is an error the sender marked retryable false.
    // An aborted send is a timeout whatever error it threw.
    const timedOut = err instanceof TimeoutError || sending.signal.aborted;
    const retryable = !timedOut && (err as { retryable?: unknown } | null)?.retryable !== false;
    return fail(err, retryable, email.subject);
  }
  // Outside the try: a failure to record a send that left must never make it retryable.
  await store.finishSend(key, {
    status: "sent",
    sentAt: now,
    providerId: result?.id ?? null,
    subject: email.subject,
    to,
  });
  return "sent";
}

/**
 * One run: every sequence in config order, each due row claimed, rendered and sent (or recorded in dry_run).
 * Rows are taken one at a time from evaluate, and this run's own sends count against the daily budget (in the chunk
 * being checked, as they pass their checks; see evaluate).
 * Only one run at a time: a run that cannot take the lock returns `locked: true` and does nothing; a lock older than
 * maxRunMs + 60s is presumed dead and taken over. The run stops with `tripped: true` when a live row would be
 * claimed beyond maxPerRun live claims (dry_run rows send nothing, so they do not count), `stoppedBy: "maxPerRun"`,
 * or when maxRunMs has passed before a row, `stoppedBy: "deadline"`. A sequence that throws is reported with its
 * `error` and the run goes on with the next one. The lock's updatedAt is refreshed on a heartbeat, so a long run is
 * never taken for a dead one, and a run whose lock was taken over stops with `stoppedBy: "lockLost"`. At the end,
 * stuck claimed rows are counted and, unless `retention` is false, send rows older than it are deleted and the
 * `lastData` of activity not seen since is cleared; a count that fails is left undefined in the report.
 * @param store - The store.
 * @param opts - The resolved options and Better Auth's basePath.
 * @param now - The run time (default: now, optional).
 * @returns The report, also logged as one JSON line with console.info.
 */
export async function runNudges(store: Store, opts: RunOptions, now = new Date()): Promise<RunReport> {
  const started = Date.now();
  const report: RunReport = {
    startedAt: now.toISOString(),
    durationMs: 0,
    tripped: false,
    perSequence: {},
  };
  const log = () => {
    report.durationMs = Date.now() - started;
    console.info(JSON.stringify({ nudge: "run", ...report }));
  };
  const runId = crypto.randomUUID();
  if (!(await store.acquireLock(runId, now, opts.maxRunMs + 60_000))) {
    report.locked = true;
    log();
    return report;
  }
  const perSequence: Record<string, SequenceReport> = Object.fromEntries(
    opts.sequences.map((s) => [s.id, { sent: 0, dryRun: 0, failed: 0, skipped: {} }]),
  );
  report.perSequence = perSequence;
  const stop = (by: NonNullable<RunReport["stoppedBy"]>) => {
    report.tripped = true;
    report.stoppedBy = by;
  };
  // The heartbeat moves the lock's clock at most every min(10s, maxRunMs / 10), not once per row.
  const beatEvery = Math.min(10_000, opts.maxRunMs / 10);
  let lastBeat = 0;
  let claims = 0;
  let duplicates = false;
  try {
    run: for (const seq of opts.sequences) {
      const r = perSequence[seq.id];
      // One failing sequence (its candidates() or a database error) must not block the ones after it.
      try {
        for await (const e of evaluate(store, opts, seq, now)) {
          const elapsed = Date.now() - started;
          if (elapsed >= opts.maxRunMs) {
            stop("deadline");
            break run;
          }
          if (elapsed - lastBeat >= beatEvery) {
            lastBeat = elapsed;
            let held = true;
            try {
              held = await store.refreshLock(runId, new Date(now.getTime() + elapsed));
            } catch (err) {
              console.error("[better-nudge] lock heartbeat failed", err);
            }
            // Another run took the lock over after this one went stale: two runs must never send side by side.
            if (!held) {
              console.error("[better-nudge] the run lock was taken over by another run: this run stops");
              stop("lockLost");
              break run;
            }
          }
          if (e.skip) {
            r.skipped[e.skip] = (r.skipped[e.skip] ?? 0) + 1;
            continue;
          }
          const live = e.mode === "live";
          if (live && claims >= opts.maxPerRun) {
            stop("maxPerRun");
            break run;
          }
          const outcome = await deliver(store, opts, e, now);
          if (outcome === "already_sent") {
            r.skipped.already_sent = (r.skipped.already_sent ?? 0) + 1;
            continue;
          }
          if (live) claims++;
          if (outcome === "duplicate") {
            if (!duplicates)
              console.error(
                "[better-nudge] duplicate claims: nudgeSend.key has no unique index, those emails were not sent",
              );
            duplicates = true;
            r.failed++;
          } else {
            r[outcome]++;
          }
        }
      } catch (err) {
        r.error = errorText(err);
        console.error(`[better-nudge] sequence ${seq.id} failed: ${r.error}`);
      }
    }
    // Housekeeping must not cost the report of the emails already sent.
    try {
      report.stuck = await store.countStuck(stuckBefore(now, opts.sendTimeoutMs));
    } catch (err) {
      console.error(`[better-nudge] counting stuck rows failed: ${errorText(err)}`);
    }
    try {
      const cutoff = opts.retentionMs === null ? null : new Date(now.getTime() - opts.retentionMs);
      report.purged = cutoff ? await store.purgeSends(cutoff) : 0;
      // An event not seen since the cutoff can no longer start or stop anything: its data goes, its dates stay
      // (deleting the row would make a later occurrence count as a first one).
      if (cutoff) await store.clearActivityData(cutoff);
    } catch (err) {
      console.error(`[better-nudge] retention purge failed: ${errorText(err)}`);
    }
  } finally {
    // A failed release only delays the next run until the lock goes stale.
    await store
      .releaseLock(runId)
      .catch((err) => console.error(`[better-nudge] lock release failed: ${errorText(err)}`));
    log();
  }
  return report;
}

const PLAN_ROWS = 500;

/**
 * The next run, read only: every sequence in config order, counted by outcome ("due" or the skip reason), with the
 * first 500 rows due listed. A sequence that throws is reported in `errors` and the plan goes on.
 * @param store - The store.
 * @param opts - The resolved options.
 * @param now - The run time (default: now, optional).
 * @returns The plan.
 */
export async function planNudges(store: Store, opts: Resolved, now = new Date()): Promise<Plan> {
  const plan: Plan = { rows: [], counts: {}, stepCounts: {}, truncated: false, errors: {} };
  for (const seq of opts.sequences) {
    const counts: Plan["counts"][string] = {};
    const byStep: Plan["stepCounts"][string] = {};
    plan.counts[seq.id] = counts;
    plan.stepCounts[seq.id] = byStep;
    try {
      for await (const e of evaluate(store, opts, seq, now)) {
        const outcome = e.skip ?? "due";
        counts[outcome] = (counts[outcome] ?? 0) + 1;
        const stepId = seq.steps[e.stepIndex].id;
        byStep[stepId] = { ...byStep[stepId], [outcome]: (byStep[stepId]?.[outcome] ?? 0) + 1 };
        if (e.skip) continue;
        if (plan.rows.length === PLAN_ROWS) {
          plan.truncated = true;
          continue;
        }
        plan.rows.push({
          sequence: seq.id,
          mode: e.mode,
          step: seq.steps[e.stepIndex].id,
          userId: e.candidate.userId,
          email: e.user?.email ?? null,
          organizationId: e.candidate.organizationId ?? null,
          organizationName: e.organization?.name ?? null,
          anchor: e.candidate.anchor.toISOString(),
          dueAt: e.dueAt.toISOString(),
          skip: null,
        });
      }
    } catch (err) {
      plan.errors[seq.id] = errorText(err);
    }
  }
  return plan;
}
