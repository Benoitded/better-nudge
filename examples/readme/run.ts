import { auth } from "./auth";

// A scheduler of your own (no HTTP, no header): the server-side call runs every sequence.
const report = await auth.api.nudgeRun();
console.log(report.locked ? "another run is in progress" : report.perSequence);
