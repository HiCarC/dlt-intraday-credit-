import { handle, trade } from "../lib/live/server.mjs";
export const POST = (request) => handle(request, (body) => trade(process.env, body));
