/**
 * Trạng thái luồng định tuyến — phục vụ panel "Luồng gọi API".
 *
 * Ghi lại request router đang chạy (để vẽ laser) và các request vừa xong
 * (để biết model nào trong combo thực sự phục vụ).
 */

export interface FlowEvent {
  /** model string client gửi lên */
  requested: string;
  /** tên combo nếu request đi qua combo, null nếu gọi thẳng provider */
  combo: string | null;
  /** model đã phục vụ (member của combo, hoặc model client gửi) */
  model: string | null;
  /** provider phục vụ (id trong ROUTER_PROVIDERS) */
  provider: string | null;
  /** HTTP status trả về client */
  status: number;
  /** thời điểm hoàn tất (ms) */
  ts: number;
}

/** Request đang chạy — để vẽ laser trên cạnh. */
export interface FlowActive {
  id: number;
  requested: string;
  combo: string | null;
  model: string | null;
  provider: string | null;
  startedAt: number;
}

const MAX_EVENTS = 50;
const MAX_ACTIVE = 100;

const events: FlowEvent[] = [];
const active = new Map<number, FlowActive>();
let nextId = 1;

/** Bắt đầu 1 request — trả về id để đóng sau. */
export function beginFlow(entry: Omit<FlowActive, 'id' | 'startedAt'>): number {
  const id = nextId++;
  active.set(id, { ...entry, id, startedAt: Date.now() });
  // Chặn rò rỉ nếu request treo — request treo sẽ tự biến mất sau 2 phút.
  if (active.size > MAX_ACTIVE) {
    const oldest = [...active.values()].sort((a, b) => a.startedAt - b.startedAt)[0];
    if (oldest) active.delete(oldest.id);
  }
  return id;
}

/** Cập nhật provider/model khi combo đã tìm ra model phục vụ được. */
export function updateFlow(id: number, patch: { provider?: string | null; model?: string | null }): void {
  const entry = active.get(id);
  if (!entry) return;
  if (patch.provider !== undefined) entry.provider = patch.provider;
  if (patch.model !== undefined) entry.model = patch.model;
}

/** Đóng 1 request và ghi vào lịch sử. Gọi nhiều lần chỉ ghi 1 lần. */
export function endFlow(id: number, event: Omit<FlowEvent, 'ts'>): void {
  const entry = active.get(id);
  if (!entry) return;
  active.delete(id);
  events.unshift({ ...event, ts: Date.now() });
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
}

/** Request đang chạy. */
export function listActive(): FlowActive[] {
  return [...active.values()];
}

/** Các request vừa xong, mới nhất trước. */
export function listFlow(): FlowEvent[] {
  return events;
}
