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

/** OpenAI Chat Completions — client gửi format openai. */
export async function POST(request: Request): Promise<Response> {
  const res = await handleRouterChat(request, 'openai');
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}
