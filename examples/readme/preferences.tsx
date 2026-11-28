import { NudgePreferences } from "better-nudge/react";
import { authClient } from "./client";

export const Settings = () => <NudgePreferences client={authClient} />; // signed in: can opt out and back in

export const FromEmailLink = ({ t }: { t: string }) => <NudgePreferences client={authClient} token={t} />;
