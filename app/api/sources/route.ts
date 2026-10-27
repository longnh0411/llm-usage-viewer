import { listSources } from '@/lib/sources';
import { machineLabel } from '@/lib/db';
import type { SourceInfoDto } from '@/lib/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  const sources: SourceInfoDto[] = listSources().map((s) => ({
    id: s.id,
    kind: s.kind,
    label: s.label,
    sizeBytes: s.sizeBytes,
    mtimeMs: s.mtimeMs,
    isSelf: s.isSelf,
  }));
  return Response.json({ sources, selfLabel: machineLabel() });
}
