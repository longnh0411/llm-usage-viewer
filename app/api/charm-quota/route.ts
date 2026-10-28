import { getCharmQuotaSnapshot } from '@/lib/charm';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Hạn mức Charm Hyper (balance + % tuần) — poll từ nút donut ở sidebar phải. */
export async function GET(): Promise<Response> {
  try {
    return Response.json(await getCharmQuotaSnapshot());
  } catch (e) {
    return Response.json(
      { configured: true, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
