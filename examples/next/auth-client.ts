import { createAuthClient } from "better-auth/react";
import { nudgeClient } from "better-nudge/client";

export const authClient = createAuthClient({ plugins: [nudgeClient()] });
