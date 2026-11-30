// Browser entry of scripts/screenshots.ts: renders the admin, or the preferences with ?view=preferences.
import { createAuthClient } from "better-auth/react";
import { createRoot } from "react-dom/client";
import { nudgeClient } from "../src/client";
import { NudgeAdmin, NudgePreferences } from "../src/react";

const authClient = createAuthClient({ plugins: [nudgeClient()] });
const preferences = new URLSearchParams(window.location.search).get("view") === "preferences";

createRoot(document.getElementById("root") as HTMLElement).render(
  preferences ? (
    <div id="shot" className="shot shot--narrow">
      <div className="card">
        <h1>Email preferences</h1>
        <NudgePreferences client={authClient} />
      </div>
    </div>
  ) : (
    <div id="shot" className="shot">
      <NudgeAdmin client={authClient} />
    </div>
  ),
);
