import { NextResponse, type NextRequest } from 'next/server';
import {
  BACKUP_TAG,
  activeJob,
  dataInfo,
  getJob,
  githubInfo,
  resolveRepo,
  resolveToken,
  startExportJob,
  startRestoreJob,
  type SyncJob,
} from '@/lib/zcode-backup';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function jobView(j: SyncJob) {
  return {
    id: j.id,
    kind: j.kind,
    status: j.status,
    lines: j.lines.slice(-40),
    startedAt: j.startedAt,
    finishedAt: j.finishedAt ?? null,
    error: j.error ?? null,
  };
}

/** GET ?id=… → trạng thái job; không id → thông tin máy + release mới nhất trên GitHub. */
export async function GET(req: NextRequest): Promise<NextResponse> {
  const id = req.nextUrl.searchParams.get('id');
  if (id) {
    const job = getJob(id);
    return job ? NextResponse.json(jobView(job)) : NextResponse.json({ error: 'Không thấy job' }, { status: 404 });
  }

  const info = dataInfo();
  const gh = githubInfo();
  let release: { asset: string; sizeMb: number; updatedAt: string } | null = null;
  let releaseError: string | null = null;
  const repo = gh.repo;
  const token = gh.tokenReady ? resolveToken() : null;
  if (repo && token) {
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${BACKUP_TAG}`, {
        headers: { ...ghHeadersFor(token) },
      });
      if (res.ok) {
        const data = (await res.json()) as { assets?: { name: string; size: number; updated_at: string }[] };
        const asset = (data.assets ?? []).filter((a) => a.name.endsWith('.tar.gz')).sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
        if (asset) release = { asset: asset.name, sizeMb: Math.round(asset.size / 1e6), updatedAt: asset.updated_at };
      } else if (res.status !== 404) {
        releaseError = `GitHub HTTP ${res.status}`;
      }
    } catch (e) {
      releaseError = e instanceof Error ? e.message : String(e);
    }
  }

  return NextResponse.json({
    ...info,
    repo,
    tokenReady: gh.tokenReady,
    release,
    releaseError,
    running: activeJob() ? jobView(activeJob() as SyncJob) : null,
  });
}

function ghHeadersFor(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'llm-usage-viewer' };
}

/** POST { action: 'export' | 'restore', includeHeavy? } → bắt đầu job nền. */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const body = (await req.json().catch(() => ({}))) as { action?: string; includeHeavy?: boolean };
  if (body.action === 'export') {
    const r = startExportJob(!!body.includeHeavy);
    return r.ok ? NextResponse.json({ ok: true, jobId: r.jobId }) : NextResponse.json({ ok: false, error: r.error }, { status: 409 });
  }
  if (body.action === 'restore') {
    const r = startRestoreJob();
    return r.ok ? NextResponse.json({ ok: true, jobId: r.jobId }) : NextResponse.json({ ok: false, error: r.error }, { status: 409 });
  }
  return NextResponse.json({ error: 'action không hợp lệ' }, { status: 400 });
}
