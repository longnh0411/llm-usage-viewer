import { createCombo, getComboByName, listCombos } from '@/lib/router/combos-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Tên combo: chỉ chữ, số, -, _, . — để dùng làm model string. */
const VALID_NAME = /^[a-zA-Z0-9_.-]+$/;

export async function GET(): Promise<Response> {
  return Response.json({ combos: listCombos() });
}

export async function POST(request: Request): Promise<Response> {
  let body: { name?: string; models?: string[] };
  try {
    body = (await request.json()) as { name?: string; models?: string[] };
  } catch {
    return Response.json({ error: 'Body không hợp lệ' }, { status: 400 });
  }

  const name = body.name?.trim() ?? '';
  if (!name) {
    return Response.json({ error: 'Thiếu tên combo' }, { status: 400 });
  }
  if (!VALID_NAME.test(name)) {
    return Response.json(
      { error: 'Tên combo chỉ gồm chữ, số, -, _ và .' },
      { status: 400 },
    );
  }
  if (getComboByName(name)) {
    return Response.json({ error: `Combo "${name}" đã tồn tại` }, { status: 400 });
  }

  const models = (body.models ?? []).filter((m) => typeof m === 'string' && m.trim());
  if (models.length === 0) {
    return Response.json({ error: 'Combo cần ít nhất 1 model' }, { status: 400 });
  }

  const combo = createCombo(name, models);
  return Response.json(combo, { status: 201 });
}
