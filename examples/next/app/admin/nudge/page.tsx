"use client";

import { NudgeAdmin } from "better-nudge/react";
import "better-nudge/react/styles.css";
import { authClient } from "../../../auth-client";

// Put this page behind your own admin guard; the plugin's routes check `isAdmin` as well.
export default function NudgePage() {
  return <NudgeAdmin client={authClient} />;
}
