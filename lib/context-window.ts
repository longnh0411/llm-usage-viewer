import fs from 'node:fs';

/**
 * Context window theo model — đọc trực tiếp model catalog của ZCode:
 * `/opt/ZCode/resources/config/provider/zcode-builtin.json`
 * (`config.modelConfigRules.modelRules[]: { modelMatch: regex, config.properties.contextWindow }`).
 * Cái "vòng tròn" trên thanh chat của ZCode đo từ catalog này — semantics là
 * **rule sau đè rule trước** (rule catch-all `.*` nằm lên đầu).
 * Fallback khi không đọc được file: DEFAULT + env `CONTEXT_WINDOW_TOKENS` override tất cả.
 */
export const DEFAULT_CONTEXT_WINDOW = 200_000;

interface CtxRule {
  re: RegExp;
  ctx: number;
}

let rulesCache: CtxRule[] | null = null;
let rulesLoaded = false;

function configPaths(): string[] {
  const custom = process.env.ZCODE_MODEL_CONFIG;
  const list = custom ? [custom] : [];
  list.push(
    '/opt/ZCode/resources/config/provider/zcode-builtin.json',
    '/Applications/ZCode.app/Contents/Resources/config/provider/zcode-builtin.json',
    'C:/Program Files/ZCode/resources/config/provider/zcode-builtin.json',
  );
  return list;
}

function loadRules(): CtxRule[] {
  if (rulesLoaded) return rulesCache ?? [];
  rulesLoaded = true;
  for (const file of configPaths()) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        config?: { modelConfigRules?: { modelRules?: unknown[] } };
      };
      const raw = parsed.config?.modelConfigRules?.modelRules;
      if (!Array.isArray(raw)) continue;
      const out: CtxRule[] = [];
      for (const r of raw as Record<string, unknown>[]) {
        const mm = r?.modelMatch;
        const ctx = Number((r?.config as Record<string, unknown> | undefined)?.properties ? ((r.config as { properties: { contextWindow?: unknown } }).properties.contextWindow) : undefined);
        if (typeof mm !== 'string' || !Number.isFinite(ctx) || ctx <= 0) continue;
        try {
          out.push({ re: new RegExp(mm, 'i'), ctx: Math.round(ctx) });
        } catch {
          // regex hỏng trong config — bỏ rule đó
        }
      }
      if (out.length) {
        rulesCache = out;
        break;
      }
    } catch {
      // file không tồn tại / json hỏng — thử path tiếp theo
    }
  }
  return rulesCache ?? [];
}

/** Limit context (token) của model — catalog ZCode > env > DEFAULT. */
export function contextWindowFor(modelId: string | null | undefined): number {
  const env = Number(process.env.CONTEXT_WINDOW_TOKENS);
  if (Number.isFinite(env) && env > 0) return Math.round(env);
  if (typeof modelId !== 'string' || modelId === '') return DEFAULT_CONTEXT_WINDOW;
  const rules = loadRules();
  let hit = DEFAULT_CONTEXT_WINDOW;
  let matched = false;
  for (const r of rules) {
    try {
      if (r.re.test(modelId)) {
        hit = r.ctx;
        matched = true;
      }
    } catch {
      // re hỏng — bỏ
    }
  }
  return matched ? hit : DEFAULT_CONTEXT_WINDOW;
}
