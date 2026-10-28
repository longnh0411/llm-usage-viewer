import { getCommandCodeQuotaSnapshot } from '@/lib/commandcode';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Hạn mức Command Code (5h/tuần + credit còn lại) — poll từ nút donut ở dock phải. */
export async function GET(): Promise<Response> {
  try {
    return Response.json(await getCommandCodeQuotaSnapshot());
  } catch (e) {
    return Response.json(
      { configured: true, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
