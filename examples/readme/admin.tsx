import { frLabels, NudgeAdmin } from "better-nudge/react";
import "better-nudge/react/styles.css";
import { authClient } from "./client";

export default function Page() {
  return <NudgeAdmin client={authClient} locale="fr" labels={{ ...frLabels, sends: "Envoyés" }} />;
}
