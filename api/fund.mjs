import { handle, fund } from "../lib/live/server.mjs";
export const POST = (request) => handle(request, (body) => fund(body));
