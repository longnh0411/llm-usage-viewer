import { NextResponse } from 'next/server';
import { getZcodeQuotaSnapshot } from '@/lib/zcode-quota';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Hạn mức ZCode (Z.ai coding plan) — poll từ nút donut ở dock phải. */
export async function GET(): Promise<NextResponse> {
  try {
    return NextResponse.json(await getZcodeQuotaSnapshot());
  } catch (e) {
    return NextResponse.json(
      { configured: true, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
