import { NextResponse, type NextRequest } from 'next/server';
import { providerKeyStatus, saveProviderKey, type ProviderKeyName } from '@/lib/provider-keys';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NAMES: ProviderKeyName[] = ['ollama', 'charm', 'zcode', 'commandcode'];

/** Trạng thái key (không bao giờ trả giá trị key). */
export function GET(): NextResponse {
  return NextResponse.json({
    keys: Object.fromEntries(NAMES.map((n) => [n, providerKeyStatus(n)])),
  });
}

/** Lưu/xoá key của 1 provider. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const body = (await req.json()) as { provider?: string; key?: string };
    const provider = body.provider as ProviderKeyName;
    if (!NAMES.includes(provider)) {
      return NextResponse.json({ error: 'provider không hợp lệ' }, { status: 400 });
    }
    saveProviderKey(provider, typeof body.key === 'string' ? body.key : '');
    return NextResponse.json({
      ok: true,
      keys: Object.fromEntries(NAMES.map((n) => [n, providerKeyStatus(n)])),
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
