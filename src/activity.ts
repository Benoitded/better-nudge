import { NAME_RE, ORGANIZATION_EVENTS, USER_EVENTS, ValidationError } from "./define";
import type { Owner, Store } from "./store";

/**
 * Records one occurrence of an event for a user or an organization.
 * @param store - The store (built on the root adapter, never inside a transaction).
 * @param owner - The user id, or `{ organizationId }` for an organization's event.
 * @param event - Event name; "signup" and "organization.created" are refused (read from createdAt), and the
 * organization events cannot be recorded for a person nor the person events for an organization.
 * @param data - Optional data kept as the event's lastData (optional).
 * @param at - When it happened (default: now).
 * @throws ValidationError on a refused or invalid event name.
 */
export async function track(
  store: Store,
  owner: Owner,
  event: string,
  data?: Record<string, unknown>,
  at: Date = new Date(),
): Promise<void> {
  if (event === "signup") throw new ValidationError("signup is recorded from user.createdAt");
  if (event === "organization.created") throw new ValidationError("organization.created is read from createdAt");
  if (!NAME_RE.test(event)) throw new ValidationError(`invalid event name: ${event}`);
  const org = typeof owner !== "string";
  if (org && USER_EVENTS.has(event)) throw new ValidationError(`${event} is a person event`);
  if (!org && ORGANIZATION_EVENTS.has(event)) throw new ValidationError(`${event} is an organization event`);
  await store.upsertActivity(owner, event, at, data);
}
