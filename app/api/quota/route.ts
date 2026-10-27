import { getOllamaQuotaSnapshot } from '@/lib/ollama';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    return Response.json(await getOllamaQuotaSnapshot());
  } catch (e) {
    return Response.json(
      { configured: true, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
