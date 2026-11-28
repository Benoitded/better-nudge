import type { NudgeOptions } from "better-nudge";

// Emails leave between 9:00 and 18:00 in the person's time zone. Needs grace >= 24h (default 48h).
export const sendWindow = {
  from: 9,
  to: 18, // excluded; from 22 to 6 wraps midnight
  timeZone: (user) => user.timeZone as string | undefined, // an IANA name, unknown ones fall back
  defaultTimeZone: "Europe/Paris", // default "UTC"
} satisfies NudgeOptions["sendWindow"];

export const scaling = {
  maxPerRun: 200, // circuit breaker, reports tripped and stoppedBy "maxPerRun"
  maxRunMs: 240_000, // starts nothing new past this, stoppedBy "deadline"
  sendTimeoutMs: 30_000,
} satisfies Partial<NudgeOptions>;
