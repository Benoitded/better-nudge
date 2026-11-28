"use client";

import { NudgePreferences } from "better-nudge/react";
import "better-nudge/react/styles.css";
import { authClient } from "../../../auth-client";

// For a signed-in person: one switch for all reminder emails and one per sequence.
export default function EmailSettings() {
  return <NudgePreferences client={authClient} />;
}
