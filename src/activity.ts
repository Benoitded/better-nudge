import { NAME_RE, ValidationError } from "./define";
import type { Store } from "./store";

/**
 * Records one occurrence of an event for a user.
 * @param store - The store (built on the root adapter, never inside a transaction).
 * @param userId - The user the event belongs to.
 * @param event - Event name; "signup" is refused (it is read from user.createdAt).
 * @param data - Optional data kept as the event's lastData (optional).
 * @param at - When it happened (default: now).
 * @throws ValidationError on "signup" or an invalid event name.
 */
export async function track(
  store: Store,
  userId: string,
  event: string,
  data?: Record<string, unknown>,
  at: Date = new Date(),
): Promise<void> {
  if (event === "signup") throw new ValidationError("signup is recorded from user.createdAt");
  if (!NAME_RE.test(event)) throw new ValidationError(`invalid event name: ${event}`);
  await store.upsertActivity(userId, event, at, data);
}
