import { handle, valuation } from "../lib/live/server.mjs";
// Collateral valuation per the Eurosystem (ECMS) haircut framework, from market and ECB data.
export const GET = async (request) => {
  const r = await handle(request, () => valuation());
  if (r.ok) r.headers.set("cache-control", "public, s-maxage=1800, stale-while-revalidate=3600");
  return r;
};
