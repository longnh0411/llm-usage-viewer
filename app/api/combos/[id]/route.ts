import { deleteCombo, updateCombo } from '@/lib/router/combos-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;

  let body: { name?: string; models?: string[] };
  try {
    body = (await request.json()) as { name?: string; models?: string[] };
  } catch {
    return Response.json({ error: 'Body không hợp lệ' }, { status: 400 });
  }

  if (body.models !== undefined) {
    const models = body.models.filter((m) => typeof m === 'string' && m.trim());
    if (models.length === 0) {
      return Response.json({ error: 'Combo cần ít nhất 1 model' }, { status: 400 });
    }
    body.models = models;
  }

  const combo = updateCombo(id, body);
  if (!combo) {
    return Response.json({ error: 'Không tìm thấy combo' }, { status: 404 });
  }
  return Response.json(combo);
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  if (!deleteCombo(id)) {
    return Response.json({ error: 'Không tìm thấy combo' }, { status: 404 });
  }
  return Response.json({ success: true });
}
