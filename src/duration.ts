const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 } as const;

/**
 * Parses a duration such as "36h", "5d" or "1.5w" into milliseconds.
 * @param input - A positive number followed by m, h, d or w.
 * @returns The duration in milliseconds.
 * @throws Error("invalid duration: <input>") on anything else.
 */
export function parseDuration(input: string): number {
  const m = /^(\d+(?:\.\d+)?)([mhdw])$/.exec(input);
  const ms = m ? Number(m[1]) * UNIT_MS[m[2] as keyof typeof UNIT_MS] : 0;
  if (!(ms > 0)) throw new Error(`invalid duration: ${input}`);
  return ms;
}
