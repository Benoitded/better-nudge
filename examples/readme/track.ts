import { auth } from "./auth";
import { authClient } from "./client";

// In the browser, for the signed-in user. The event must be listed in `clientEvents` (default: none).
await authClient.nudge.track({ event: "search" });

// On the server, where the action happens.
await auth.api.nudgeTrack({ body: { userId: "u_1", event: "search", data: { city: "Lyon" } } });

// Once, for history older than the plugin, so stopWhen knows what happened before.
await auth.api.nudgeBackfill({
  body: { event: "first_search", rows: [{ userId: "u_1", firstAt: new Date("2025-03-01"), lastAt: new Date("2025-06-01"), count: 4 }] },
});
