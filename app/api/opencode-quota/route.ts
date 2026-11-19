import { NextResponse } from 'next/server';
import { getOpencodeFreeQuotaSnapshot } from '@/lib/opencode-quota';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Hạn mức model free của OpenCode (ước tính từ DB local) — poll từ donut trên menu. */
export async function GET(): Promise<NextResponse> {
  try {
    return NextResponse.json(await getOpencodeFreeQuotaSnapshot());
  } catch (e) {
    return NextResponse.json(
      { configured: true, error: e instanceof Error ? e.message : String(e) },
      { status: 500 },
    );
  }
}
