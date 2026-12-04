'use client';

import { useCallback, useEffect, useState } from 'react';
import type { SourceInfoDto } from '@/lib/types';
import { DashboardHeader } from '@/app/_components/DashboardHeader';
import { SessionListPanel } from '@/app/_components/SessionListPanel';

interface SourcesResp {
  sources: SourceInfoDto[];
  selfLabel: string;
}

const SOURCE_STORAGE_KEY = 'zuv-source';

/** Trang danh sách phiên làm việc — tách từ dashboard để có chỗ rộng. */
export default function SessionsPage() {
  const [sources, setSources] = useState<SourceInfoDto[]>([]);
  const [source, setSource] = useState('');
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [nonce, setNonce] = useState(0);

  const selectSource = useCallback((id: string) => {
    setSource(id);
    try {
      window.localStorage.setItem(SOURCE_STORAGE_KEY, id);
    } catch {
      /* bỏ qua khi localStorage bị chặn */
    }
  }, []);

  useEffect(() => {
    fetch('/api/sources')
      .then((r) => r.json())
      .then((d: SourcesResp) => {
        setSourcesLoading(false);
        setSources(d.sources ?? []);
        let saved: string | null = null;
        try {
          saved = window.localStorage.getItem(SOURCE_STORAGE_KEY);
        } catch {
          /* bỏ qua khi localStorage bị chặn */
        }
        const list = d.sources ?? [];
        const preferred = list.find((s) => s.id === saved) ?? list[0];
        setSource(preferred?.id ?? '');
      })
      .catch(() => setSourcesLoading(false));
  }, [nonce]);

  const selected = sources.find((s) => s.id === source);

  return (
    <div className="h-screen flex flex-col overflow-hidden aurora-bg">
      <DashboardHeader
        sources={sources}
        source={source}
        sourcesLoading={sourcesLoading}
        onSelectSource={selectSource}
        onRefresh={() => setNonce((n) => n + 1)}
      />

      <div className="w-full flex-1 min-h-0 overflow-y-auto px-4 lg:px-8 pt-4 lg:pt-6 pb-6">
        <SessionListPanel source={source} sources={sources} nonce={nonce} selected={selected} />
      </div>
    </div>
  );
}
