"use client";

import { NudgePreferences } from "better-nudge/react";
import "better-nudge/react/styles.css";
import { useEffect, useState } from "react";
import { authClient } from "../../auth-client";

// The target of `unsubscribe.redirectTo`: the link of an email arrives here with `?t=`, signed out is fine.
export default function Unsubscribe() {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => setToken(new URLSearchParams(window.location.search).get("t")), []);
  if (!token) return null;
  return <NudgePreferences client={authClient} token={token} />;
}
