import { auth } from "../../../../auth";

// Vercel crons send GET with `Authorization: Bearer $CRON_SECRET`.
export async function GET(request: Request) {
  if (request.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const report = await auth.api.nudgeRun({
    headers: new Headers({ authorization: `Bearer ${process.env.NUDGE_SECRET}` }),
  });
  return Response.json(report);
}
