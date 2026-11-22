import { handle, activate } from "../lib/live/server.mjs";
export const POST = (request) => handle(request, (body) => activate(process.env, body));
