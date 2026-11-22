import { handle, prices } from "../lib/live/server.mjs";
// Called by the app on load and by the daily cron. It only publishes when the
// oracle needs it (new RedStone data, or prices getting close to Blend's 24h limit).
export const GET = (request) => handle(request, () => prices(process.env));
