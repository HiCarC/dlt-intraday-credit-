import { env } from 'cloudflare:workers';
import { handleApi } from '../../../../lib/api.mjs';
import manifest from '../../../../lib/manifest.json';
export const dynamic='force-dynamic';
export async function GET(request:Request){return handleApi(request,env,manifest);}
export async function POST(request:Request){return handleApi(request,env,manifest);}
