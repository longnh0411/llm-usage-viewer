import { listActive, listFlow } from '@/lib/router/flow';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Luồng định tuyến của router — panel "Luồng gọi API". */
export async function GET(): Promise<Response> {
  return Response.json({ active: listActive(), events: listFlow() });
}
