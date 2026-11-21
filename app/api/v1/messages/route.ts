import { handleRouterChat } from '@/lib/router/chat';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { headers: CORS });
}

/** Anthropic Messages — client gửi format claude. */
export async function POST(request: Request): Promise<Response> {
  const res = await handleRouterChat(request, 'claude');
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}
