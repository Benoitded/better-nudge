import { renderTemplate, TimeoutError, withTimeout } from "../render";
import type { Store } from "../store";
import type { NudgeUser, PlanRow, RunReport, SequenceReport } from "../types";
import { signUnsubscribe, unsubscribeUrl } from "../unsubscribe";
import { type Evaluated, evaluate, type Resolved } from "./evaluate";

type RunOptions = Resolved & { basePath: string };
type Outcome = "already_sent" | "sent" | "dryRun" | "failed";

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);

/**
 * Claims, renders and (in live mode) sends one evaluated row with no skip, then records how it ended.
 * When in doubt the email is dropped rather than sent twice: only a send that throws stays retryable.
 * @param store - The store.
 * @param opts - The run options.
 * @param e - The evaluated row (skip null, so it has a user with an email).
 * @param now - The run time, used as sentAt so the daily budget counts this run's sends.
 * @returns How the row ended; "already_sent" when another run holds the key.
 */
async function deliver(store: Store, opts: RunOptions, e: Evaluated, now: Date): Promise<Outcome> {
  const { seq, candidate, stepIndex, key, mode } = e;
  const user = e.user as NudgeUser;
  const step = seq.steps[stepIndex];
  const to = opts.testRecipient ?? user.email;
  const claimed = await store.claimSend({
    key,
    userId: user.id,
    sequence: seq.id,
    step: stepIndex,
    anchor: candidate.anchor,
    mode,
    category: step.category,
    status: "claimed",
    to,
    subject: "",
  });
  if (!claimed) return "already_sent";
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
    email = await renderTemplate(step, {
      user,
      data: candidate.data ?? {},
      sequence: seq.id,
      step: stepIndex,
      anchor: candidate.anchor,
      locale: opts.locale?.(user),
      unsubscribeUrl: unsubscribe,
      appUrl: opts.appUrl,
    });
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
  try {
    result = await withTimeout(
      opts.send({ from: opts.from, to, ...email, headers, idempotencyKey: key }),
      opts.sendTimeoutMs,
      "send timed out",
    );
  } catch (err) {
    // After a timeout the email may have left, so it is never retried.
    return fail(err, !(err instanceof TimeoutError), email.subject);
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
 * Rows are taken one at a time from evaluate, so this run's own sends count against the daily budget.
 * Stops the whole run with `tripped: true` when a row would be claimed beyond maxPerRun claims. A sequence that
 * throws is reported with its `error` and the run goes on with the next one.
 * @param store - The store.
 * @param opts - The resolved options and Better Auth's basePath.
 * @param now - The run time (default: now, optional).
 * @returns The report, also logged as one JSON line with console.info.
 */
export async function runNudges(store: Store, opts: RunOptions, now = new Date()): Promise<RunReport> {
  const started = Date.now();
  const perSequence: Record<string, SequenceReport> = Object.fromEntries(
    opts.sequences.map((s) => [s.id, { sent: 0, dryRun: 0, failed: 0, skipped: {} }]),
  );
  const report: RunReport = { startedAt: now.toISOString(), durationMs: 0, tripped: false, perSequence };
  let claims = 0;
  try {
    run: for (const seq of opts.sequences) {
      const r = perSequence[seq.id];
      // One failing sequence (its candidates() or a database error) must not block the ones after it.
      try {
        for await (const e of evaluate(store, opts, seq, now)) {
          if (e.skip) {
            r.skipped[e.skip] = (r.skipped[e.skip] ?? 0) + 1;
            continue;
          }
          if (claims >= opts.maxPerRun) {
            report.tripped = true;
            break run;
          }
          const outcome = await deliver(store, opts, e, now);
          if (outcome === "already_sent") {
            r.skipped.already_sent = (r.skipped.already_sent ?? 0) + 1;
          } else {
            claims++;
            r[outcome]++;
          }
        }
      } catch (err) {
        r.error = errorText(err);
        console.error(`[better-nudge] sequence ${seq.id} failed: ${r.error}`);
      }
    }
  } finally {
    report.durationMs = Date.now() - started;
    console.info(JSON.stringify({ nudge: "run", ...report }));
  }
  return report;
}

/**
 * The next run, read only: every due candidate of every sequence, in config order, with its skip reason.
 * @param store - The store.
 * @param opts - The resolved options.
 * @param now - The run time (default: now, optional).
 * @returns One row per due candidate.
 */
export async function planNudges(store: Store, opts: Resolved, now = new Date()): Promise<PlanRow[]> {
  const rows: PlanRow[] = [];
  for (const seq of opts.sequences) {
    for await (const e of evaluate(store, opts, seq, now)) {
      rows.push({
        sequence: seq.id,
        step: e.stepIndex,
        userId: e.candidate.userId,
        email: e.user?.email ?? null,
        anchor: e.candidate.anchor.toISOString(),
        dueAt: e.dueAt.toISOString(),
        skip: e.skip,
      });
    }
  }
  return rows;
}
