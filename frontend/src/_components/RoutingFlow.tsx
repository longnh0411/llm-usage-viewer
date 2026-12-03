'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BaseEdge,
  Handle,
  Position,
  ReactFlow,
  ReactFlowProvider,
  getBezierPath,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Layers, Route, Zap } from 'lucide-react';
import { ROUTER_PROVIDERS, resolveModel } from '@/lib/router/model-catalog';

/* Provider nào dùng logo nào trong /brands. */
const PROVIDER_LOGO: Record<string, string> = {
  ollama: '/brands/ollama.svg',
  glm: '/brands/zcode.png',
};

interface Combo {
  id: string;
  name: string;
  models: string[];
}

interface FlowEvent {
  requested: string;
  combo: string | null;
  model: string | null;
  provider: string | null;
  status: number;
  ts: number;
}

interface FlowActive {
  id: number;
  requested: string;
  combo: string | null;
  model: string | null;
  provider: string | null;
  startedAt: number;
}

interface FlowResp {
  events?: FlowEvent[];
  active?: FlowActive[];
}

const PROVIDER_COLOR: Record<string, string> = {
  ollama: '#10b981',
  glm: '#f59e0b',
};

/* ------------------------------------------------------------------ nodes */

function RouterNode({ data }: { data: { count: number } }) {
  return (
    <div className="topology-router-core relative z-[1] flex items-center gap-2 rounded-xl border-2 border-accent-violet bg-obsidian-900/95 px-4 py-2.5">
      <Handle type="source" position={Position.Top} id="top" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Bottom} id="bottom" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Left} id="left" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Right} id="right" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Left} id="t-left" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Route className="h-4 w-4 shrink-0 text-accent-violetbright" />
      <span className="text-xs font-bold text-obsidian-text">Router</span>
      {data.count > 0 ? (
        <span className="topology-router-badge ml-1 rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold text-black">
          {data.count}
        </span>
      ) : null}
    </div>
  );
}

function ComboNode({ data }: { data: { label: string; models: string[]; active: boolean } }) {
  return (
    <div
      className={`flex items-center gap-2 rounded-lg border-2 bg-obsidian-900/95 px-3 py-2 ${
        data.active ? 'border-amber-400 shadow-[0_0_16px_rgba(245,158,11,0.45)]' : 'border-obsidian-border'
      }`}
    >
      <Handle type="target" position={Position.Top} id="top" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Bottom} id="bottom" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Left} id="left" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Bottom} id="s-bottom" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Right} id="s-right" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Layers className="h-3.5 w-3.5 shrink-0 text-amber-400" />
      <span className="text-xs font-semibold text-obsidian-text">{data.label}</span>
      <span className="font-mono text-[10px] text-obsidian-muted">{data.models.length}</span>
    </div>
  );
}

function ProviderNode({ data }: { data: { label: string; color: string; logo?: string; active: boolean } }) {
  return (
    <div
      className="flex items-center gap-2 rounded-lg border-2 bg-obsidian-900/95 px-3 py-2"
      style={{
        borderColor: data.active ? data.color : 'var(--color-obsidian-border, #1e2433)',
        boxShadow: data.active ? `0 0 16px ${data.color}55` : 'none',
      }}
    >
      <Handle type="target" position={Position.Top} id="top" className="!h-0 !w-0 !border-0 !bg-transparent" />
      <Handle type="target" position={Position.Left} id="left" className="!h-0 !w-0 !border-0 !bg-transparent" />
      {data.logo ? (
        <img src={data.logo} alt="" className="h-4 w-4 shrink-0 object-contain invert" />
      ) : null}
      <span className="whitespace-nowrap text-xs font-medium text-obsidian-text">{data.label}</span>
      {data.active ? (
        <span className="relative flex h-2 w-2 shrink-0">
          <span
            className="animate-ping absolute inline-flex h-full w-full rounded-full opacity-75"
            style={{ backgroundColor: data.color }}
          />
          <span className="relative inline-flex h-2 w-2 rounded-full" style={{ backgroundColor: data.color }} />
        </span>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ edges */

function FlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
}: {
  id: string;
  sourceX: number;
  sourceY: number;
  targetX: number;
  targetY: number;
  sourcePosition: Position;
  targetPosition: Position;
  data?: { active?: boolean };
}) {
  const [path] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition });
  const active = !!data?.active;

  if (!active) {
    return (
      <BaseEdge
        id={id}
        path={path}
        style={{ stroke: 'rgba(98,114,143,0.45)', strokeWidth: 1.5, strokeDasharray: '4 4' }}
      />
    );
  }

  /* Laser: lõi trắng + halo cyan + hạt chạy dọc đường. */
  const filterId = `laser-${id}`;
  return (
    <g>
      <defs>
        <filter id={filterId} x="-40%" y="-40%" width="180%" height="180%">
          <feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="2" seed="2" result="noise">
            <animate attributeName="baseFrequency" values="0.8;1.4;0.8" dur="0.25s" repeatCount="indefinite" />
          </feTurbulence>
          <feDisplacementMap in="SourceGraphic" in2="noise" scale="3" xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
      <path d={path} fill="none" stroke="#22d3ee" strokeWidth={9} strokeOpacity={0.32} strokeLinecap="round" filter={`url(#${filterId})`} className="topology-edge-halo" />
      <path d={path} fill="none" stroke="#4ade80" strokeWidth={4} strokeOpacity={0.85} strokeLinecap="round" className="topology-edge-plasma" />
      <BaseEdge id={id} path={path} style={{ stroke: '#f8fafc', strokeWidth: 2, opacity: 1 }} className="topology-edge-kame" />
      {[0, 1, 2, 3].map((i) => (
        <circle key={i} r={i % 2 === 0 ? 3.5 : 2.2} fill={i % 3 === 0 ? '#fde047' : '#67e8f9'} opacity={0.95}>
          <animateMotion dur={`${0.4 + i * 0.08}s`} repeatCount="indefinite" path={path} begin={`${i * 0.09}s`} />
        </circle>
      ))}
    </g>
  );
}

const nodeTypes = { router: RouterNode, combo: ComboNode, provider: ProviderNode };
const edgeTypes = { flow: FlowEdge };

/**
 * Canvas vẽ graph — nằm trong ReactFlowProvider để dùng được useReactFlow.
 */
function FlowCanvas({ nodes, edges }: { nodes: unknown[]; edges: unknown[] }) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const { fitView } = useReactFlow();

  const onInit = useCallback(
    (instance: { fitView: (o: { padding: number; duration: number; maxZoom: number }) => void }) => {
      setTimeout(() => instance.fitView({ padding: 0.15, duration: 200, maxZoom: 1 }), 50);
    },
    [],
  );

  /* Số node đổi (combo nạp xong) → vừa khung lại sau khi React Flow đo xong. */
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        fitView({ padding: 0.15, duration: 200, maxZoom: 1 });
      } catch {
        /* chưa sẵn sàng */
      }
    }, 120);
    return () => clearTimeout(t);
  }, [fitView, nodes.length]);

  /* Vừa đổi kích thước khung thì vừa khung lại. */
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      try {
        fitView({ padding: 0.15, duration: 200, maxZoom: 1 });
      } catch {
        /* chưa sẵn sàng */
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fitView]);

  return (
    <div
      ref={wrapperRef}
      className="h-[420px] w-full min-w-0 overflow-hidden rounded-lg border border-obsidian-border/60 bg-obsidian-950/40"
    >
      <ReactFlow
        nodes={nodes as never}
        edges={edges as never}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.15, duration: 200, maxZoom: 1 }}
        minZoom={0.15}
        maxZoom={2}
        onInit={onInit}
        proOptions={{ hideAttribution: true }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        className="topology-flow"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ panel */

/**
 * Panel "Luồng gọi API" — topology định tuyến của router.
 *
 * Node trung tâm là router; node vàng là combo; node provider ở ngoài.
 * Tia laser chạy trên cạnh đang có request. Không có request thì cạnh vẽ nét đứt.
 */
export function RoutingFlow() {
  const [combos, setCombos] = useState<Combo[]>([]);
  const [flow, setFlow] = useState<{ events: FlowEvent[]; active: FlowActive[] }>({
    events: [],
    active: [],
  });

  /* Combo: nạp 1 lần. */
  useEffect(() => {
    let alive = true;
    fetch('/api/combos')
      .then((r) => r.json())
      .then((d: { combos?: Combo[] }) => {
        if (alive) setCombos(d.combos ?? []);
      })
      .catch(() => {
        if (alive) setCombos([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  /* Flow: poll 1s (đồng bộ pattern của LiveTokens). */
  useEffect(() => {
    let alive = true;
    /* Chỉ setState khi nội dung đổi — nếu không, node array đổi identity mỗi
       giây và React Flow không bao giờ đo xong (node bị ẩn). */
    let lastRaw = '';
    const load = () => {
      if (document.hidden) return;
      fetch('/api/router-flow')
        .then((r) => r.json())
        .then((d: FlowResp) => {
          if (!alive) return;
          const raw = JSON.stringify({ e: d.events ?? [], a: d.active ?? [] });
          if (raw === lastRaw) return;
          lastRaw = raw;
          setFlow({ events: d.events ?? [], active: d.active ?? [] });
        })
        .catch(() => {
          /* lỗi 1 nhịp — nhịp sau tự thử lại */
        });
    };
    load();
    const timer = setInterval(load, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  /* Provider đang có request. */
  const activeProviders = useMemo(() => {
    const s = new Set<string>();
    for (const a of flow.active) if (a.provider) s.add(a.provider);
    for (const e of flow.events) if (e.provider) s.add(e.provider);
    return s;
  }, [flow]);

  /* Combo đang có request. */
  const activeCombos = useMemo(() => {
    const s = new Set<string>();
    for (const a of flow.active) if (a.combo) s.add(a.combo);
    for (const e of flow.events) if (e.combo) s.add(e.combo);
    return s;
  }, [flow]);

  /* Provider nào được combo nào dùng — để vẽ cạnh combo → provider. */
  const comboProviders = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const c of combos) {
      const set = new Set<string>();
      for (const m of c.models) {
        const p = resolveModel(m)?.provider;
        if (p) set.add(p);
      }
      map.set(c.name, set);
    }
    return map;
  }, [combos]);

  const { nodes, edges } = useMemo(() => {
    const nodes: unknown[] = [];
    const edges: unknown[] = [];

    const routerId = 'router';
    nodes.push({
      id: routerId,
      type: 'router',
      position: { x: 0, y: 0 },
      draggable: false,
      data: { count: flow.active.length },
    });

    const comboList = combos;
    const providerList = Object.keys(ROUTER_PROVIDERS);

    /* Combo: cột giữa, xếp dọc. */
    const COMBO_X = 160;
    const COMBO_Y0 = -46;
    const COMBO_STEP = 62;

    comboList.forEach((c, i) => {
      const id = `combo-${c.id}`;
      nodes.push({
        id,
        type: 'combo',
        position: { x: COMBO_X, y: COMBO_Y0 + i * COMBO_STEP },
        draggable: false,
        data: { label: c.name, models: c.models, active: activeCombos.has(c.name) },
      });

      /* Cạnh router → combo. */
      edges.push({
        id: `e-router-${id}`,
        type: 'flow',
        source: routerId,
        sourceHandle: 'right',
        target: id,
        targetHandle: 'left',
        data: { active: activeCombos.has(c.name) },
        style: { stroke: 'rgba(98,114,143,0.45)', strokeWidth: 1.5, strokeDasharray: '4 4' },
      });

      /* Cạnh combo → provider. */
      const targets = comboProviders.get(c.name) ?? new Set<string>();
      targets.forEach((p) => {
        edges.push({
          id: `e-${id}-${p}`,
          type: 'flow',
          source: id,
          sourceHandle: 's-right',
          target: `provider-${p}`,
          targetHandle: 'left',
          data: { active: activeProviders.has(p) },
          style: { stroke: 'rgba(98,114,143,0.45)', strokeWidth: 1.5, strokeDasharray: '4 4' },
        });
      });
    });

    /* Provider: cột phải, xếp dọc. */
    const PROVIDER_X = 330;
    const PROVIDER_Y0 = -40;
    const PROVIDER_STEP = 70;

    providerList.forEach((p, i) => {
      const id = `provider-${p}`;
      const cfg = ROUTER_PROVIDERS[p as keyof typeof ROUTER_PROVIDERS];
      nodes.push({
        id,
        type: 'provider',
        position: { x: PROVIDER_X, y: PROVIDER_Y0 + i * PROVIDER_STEP },
        draggable: false,
        data: {
          label: cfg.label,
          color: PROVIDER_COLOR[p] ?? '#6b7280',
          logo: PROVIDER_LOGO[p],
          active: activeProviders.has(p),
        },
      });

      /* Cạnh router → provider (đường gọi thẳng, không qua combo). */
      edges.push({
        id: `e-router-${id}`,
        type: 'flow',
        source: routerId,
        sourceHandle: 'right',
        target: id,
        targetHandle: 'left',
        data: { active: activeProviders.has(p) },
        style: { stroke: 'rgba(98,114,143,0.45)', strokeWidth: 1.5, strokeDasharray: '4 4' },
      });
    });

    return { nodes, edges };
  }, [combos, comboProviders, activeProviders, activeCombos, flow.active.length]);

  const last = flow.events[0];

  return (
    <section aria-label="Luồng gọi API" className="glass-strong glass-hover rounded-2xl p-4 shadow-2xl">
      <div className="flex items-center gap-2.5 border-b border-obsidian-border/80 pb-3">
        <span className="p-1.5 rounded-lg bg-violet-950/60 border border-violet-800/40 text-accent-violetbright">
          <Route className="h-4 w-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-bold tracking-wide text-obsidian-text">Luồng gọi API</h2>
          <p className="text-xs text-obsidian-muted">CLI → combo → provider</p>
        </div>
        {flow.active.length > 0 ? (
          <span className="ml-auto flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-800/40 bg-emerald-950/70 px-2 py-1 font-mono text-[10px] text-accent-emerald">
            <span className="relative flex h-1.5 w-1.5">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-emerald-500" />
            </span>
            {flow.active.length}
          </span>
        ) : null}
      </div>

      <div className="mt-3">
        <ReactFlowProvider>
          <FlowCanvas nodes={nodes} edges={edges} />
        </ReactFlowProvider>
      </div>

      {/* Request gần nhất */}
      <div className="mt-3 border-t border-obsidian-border/80 pt-3">
        <p className="mb-1.5 text-[10px] font-medium uppercase tracking-wide text-obsidian-muted">
          Request gần nhất
        </p>
        {last ? (
          <div className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Zap
                className={`h-3 w-3 shrink-0 ${last.status < 400 ? 'text-accent-emerald' : 'text-accent-rose'}`}
              />
              <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-obsidian-text" title={last.requested}>
                {last.requested}
              </span>
              <span className="shrink-0 font-mono text-[10px] text-obsidian-muted">{last.status}</span>
            </div>
            {last.combo ? (
              <div className="flex items-center gap-1.5 pl-4">
                <Layers className="h-3 w-3 shrink-0 text-amber-400" />
                <span className="font-mono text-[10px] text-obsidian-muted">combo {last.combo}</span>
                {last.model ? (
                  <>
                    <span className="text-obsidian-700">→</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-obsidian-text" title={last.model}>
                      {last.model}
                    </span>
                  </>
                ) : (
                  <span className="font-mono text-[10px] text-accent-rose">hết combo</span>
                )}
              </div>
            ) : null}
          </div>
        ) : (
          <p className="text-[11px] text-obsidian-muted">Chưa có request nào qua router.</p>
        )}
      </div>
    </section>
  );
}
