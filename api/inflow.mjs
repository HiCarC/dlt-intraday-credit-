import { handle, inflow } from "../lib/live/server.mjs";
// Simulated incoming T2 payments to the bank, used to repay intraday credit.
export const POST = (request) => handle(request, (body) => inflow(process.env, body));
