/**
 * Router core — xử lý 1 request chat tới upstream provider.
 *
 * Rút gọn từ 9Router: `open-sse/handlers/chatCore.js` (600+ dòng) +
 * `src/sse/handlers/chat.js` (339 dòng). Giữ nguyên đường đi của engine:
 *
 *   detect format client → resolve model → lấy credentials → dịch format
 *   → gọi upstream → trả SSE (streaming) hoặc JSON (non-streaming)
 *
 * Bỏ (không thuộc phạm vi bản rút gọn): combo routing, account rotation,
 * RTK / headroom / pxpipe (nén token), capacity adapter, MITM, OSS/OAuth
 * provider, usage DB của 9Router.
 */
import { FORMATS } from './translator/formats.js';
import { translateRequest, translateResponse, initState } from './translator/index.js';
import { getExecutor } from './executors/index.js';
import { proxyAwareFetch } from './utils/proxyFetch.js';
import { createStreamController } from './utils/streamHandler.js';
import { stripThinkingSuffix } from './translator/concerns/thinkingUnified.js';
import { defaultClaudeToolType } from './translator/concerns/toolCall.js';
import { ollamaBodyToOpenAI, ollamaToOpenAIResponse } from './translator/response/ollama-to-openai.js';
import {
  claudeMessageToOpenAICompletion,
  openAICompletionToClaudeMessage,
} from './translator/non-streaming';
import { resolveModel, glmEndpointFor, type RouterProviderId } from './model-catalog';
import { getProviderKey } from '../provider-keys';
import { getGlmToken } from './glm-credential';
import { resolveComboModels, runComboFallback } from './combo';
import { beginFlow, endFlow, updateFlow } from './flow';

export type SourceFormat = 'openai' | 'claude';

export interface RouterCredentials {
  apiKey: string;
  connectionName: string;
}

export interface RouterRequestContext {
  sourceFormat: SourceFormat;
  model: string;
  body: Record<string, unknown>;
  credentials: RouterCredentials;
  /** id request để log */
  requestId: string;
}

export interface UpstreamTarget {
  provider: RouterProviderId;
  modelId: string;
  upstreamModelId: string;
  url: string;
  /** format upstream trả về */
  upstreamFormat: 'openai' | 'claude' | 'ollama';
  headers: Record<string, string>;
}

export class RouterError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'RouterError';
  }
}

/** Lấy credential của provider: key nhập tay trong app, hoặc token từ 9Router. */
export function providerCredential(provider: RouterProviderId): RouterCredentials | null {
  const apiKey = provider === 'glm' ? getGlmToken() : getProviderKey(provider);
  if (!apiKey) return null;
  return { apiKey, connectionName: provider };
}

/**
 * Dựng target upstream: URL + header, theo format client gửi lên.
 *
 * GLM có 2 endpoint. Client gọi /v1/messages (claude) → dùng endpoint
 * anthropic của Z.ai, không cần dịch format. Client gọi
 * /v1/chat/completions (openai) → dùng endpoint openai của Z.ai.
 *
 * `runtimeTransport` được executor đọc để chọn URL + header — dùng cùng
 * cơ chế với 9Router nên không phải dựng URL thủ công.
 */
export function buildUpstreamTarget(
  sourceFormat: SourceFormat,
  model: string,
  credentials: RouterCredentials,
): UpstreamTarget {
  const resolved = resolveModel(model);
  if (!resolved) {
    throw new RouterError(`Model không hợp lệ: ${model}`, 400);
  }

  const { provider, upstreamModelId } = resolved;

  if (provider === 'glm') {
    const ep = glmEndpointFor(sourceFormat);
    return {
      provider,
      modelId: resolved.modelId,
      upstreamModelId,
      url: `${ep.baseUrl}${ep.urlSuffix}`,
      upstreamFormat: ep.format,
      headers: {
        'Content-Type': 'application/json',
        ...ep.headers,
        [ep.auth.header]: ep.auth.scheme === 'bearer' ? `Bearer ${credentials.apiKey}` : credentials.apiKey,
      },
    };
  }

  // Ollama: endpoint native /api/chat, format ollama, auth bearer
  const p = resolved.providerConfig;
  return {
    provider,
    modelId: resolved.modelId,
    upstreamModelId,
    url: `${p.baseUrl}${p.urlSuffix}`,
    upstreamFormat: p.format,
    headers: {
      'Content-Type': 'application/json',
      ...p.headers,
      [p.auth.header]: p.auth.scheme === 'bearer' ? `Bearer ${credentials.apiKey}` : credentials.apiKey,
    },
  };
}

/**
 * Shape credentials mà executor của 9Router mong đợi.
 * `runtimeTransport` là kênh chọn endpoint cho provider nhiều endpoint (GLM).
 */
function executorCredentials(target: UpstreamTarget, credentials: RouterCredentials): Record<string, unknown> {
  const c: Record<string, unknown> = {
    apiKey: credentials.apiKey,
    accessToken: undefined,
    connectionName: credentials.connectionName,
  };

  if (target.provider === 'glm') {
    const ep = glmEndpointFor(target.upstreamFormat === 'claude' ? 'claude' : 'openai');
    c.runtimeTransport = {
      baseUrl: ep.baseUrl,
      urlSuffix: ep.urlSuffix,
      format: ep.format,
      headers: ep.headers,
      auth: ep.auth,
    };
  }
  return c;
}

/** Đọc format client từ body (fallback khi không có endpoint hint). */
export function detectSourceFormat(body: Record<string, unknown>): SourceFormat {
  // Dấu hiệu OpenAI: các field chỉ OpenAI mới có
  if (
    body.stream_options ||
    body.response_format ||
    body.logprobs !== undefined ||
    body.top_logprobs !== undefined ||
    body.n !== undefined ||
    body.presence_penalty !== undefined ||
    body.frequency_penalty !== undefined ||
    body.logit_bias ||
    body.user
  ) {
    return 'openai';
  }
  return 'claude';
}

/** Chuẩn hoá body về shape OpenAI (nguồn trung gian của translator). */
function toOpenaiShape(body: Record<string, unknown>, sourceFormat: SourceFormat): Record<string, unknown> {
  return { ...body };
}

/**
 * Dịch body theo cặp format, dùng engine translator của 9Router.
 * openai→claude, claude→openai, openai→ollama đều đã đăng ký sẵn.
 */
export function translateBody(
  sourceFormat: SourceFormat,
  targetFormat: 'openai' | 'claude' | 'ollama',
  model: string,
  body: Record<string, unknown>,
  stream: boolean,
  credentials: RouterCredentials,
): Record<string, unknown> {
  // translator/index.js là JS: TS suy luận tham số có default = null thành kiểu null.
  // as never để truyền được giá trị thật mà không phải ép any.
  const out = translateRequest(
    sourceFormat,
    targetFormat,
    model,
    body,
    stream,
    credentials as unknown as Record<string, unknown>,
    null as never,
    null as never,
    [],
    null as never,
    null as never,
  );
  if (!out) {
    throw new RouterError(`Không dịch được request ${sourceFormat} → ${targetFormat}`, 400);
  }
  return out as Record<string, unknown>;
}

/** Gửi request lên upstream, không xử lý body. */
async function callUpstream(
  target: UpstreamTarget,
  body: Record<string, unknown>,
  stream: boolean,
  signal: AbortSignal,
  credentials: RouterCredentials,
): Promise<Response> {
  const executor = getExecutor(target.provider);
  const result = await executor.execute({
    model: target.upstreamModelId,
    body,
    stream,
    credentials: executorCredentials(target, credentials),
    signal,
    log: undefined,
    proxyOptions: null,
  });
  return result.response;
}

/**
 * Xử lý 1 request chat. Trả về Response (SSE hoặc JSON) cho Next route.
 */
export async function handleRouterChat(
  request: Request,
  sourceFormat: SourceFormat,
): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: { message: 'Body không phải JSON hợp lệ' } }, { status: 400 });
  }

  const model = typeof body.model === 'string' ? body.model : '';
  if (!model) {
    return Response.json({ error: { message: 'Thiếu trường "model"' } }, { status: 400 });
  }

  // Model có thể là tên combo → thử lần lượt từng model trong combo.
  const comboModels = resolveComboModels(model);
  if (comboModels) {
    // Model trong combo phục vụ được là model đầu tiên trả 2xx.
    let served: string | null = null;
    const flowId = beginFlow({ requested: model, combo: model, model: null, provider: null });
    const res = await runComboFallback(comboModels, async (comboModel) => {
      const r = await callSingleModel(body, comboModel, sourceFormat);
      if (r.ok) {
        served = comboModel;
        updateFlow(flowId, {
          provider: resolveModel(comboModel)?.provider ?? null,
          model: comboModel,
        });
      }
      return r;
    });
    const event = {
      requested: model,
      combo: model,
      provider: served ? (resolveModel(served)?.provider ?? null) : null,
      model: served,
      status: res.status,
    };
    return closeFlowOnBodyEnd(res, flowId, event);
  }

  const provider = resolveModel(model)?.provider ?? null;
  const flowId = beginFlow({ requested: model, combo: null, model, provider });
  const res = await callSingleModel(body, model, sourceFormat);
  const event = { requested: model, combo: null, provider, model, status: res.status };
  return closeFlowOnBodyEnd(res, flowId, event);
}

/**
 * Giữ laser sáng tới khi body response kết thúc (stream) — gọi endFlow khi
 * body đóng. Body rỗng thì đóng ngay.
 */
function closeFlowOnBodyEnd(
  res: Response,
  flowId: number,
  event: { requested: string; combo: string | null; provider: string | null; model: string | null; status: number },
): Response {
  if (!res.body) {
    endFlow(flowId, event);
    return res;
  }
  const reader = res.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          endFlow(flowId, event);
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (e) {
        endFlow(flowId, { ...event, status: 499 });
        controller.error(e);
      }
    },
    cancel(reason) {
      endFlow(flowId, { ...event, status: 499 });
      void reader.cancel(reason);
    },
  });
  return new Response(body, { status: res.status, headers: res.headers });
}

/**
 * Gửi request tới 1 model cụ thể và trả về response đã dịch sang format client.
 */
async function callSingleModel(
  body: Record<string, unknown>,
  model: string,
  sourceFormat: SourceFormat,
): Promise<Response> {
  const target = buildUpstreamTarget(sourceFormat, model, { apiKey: '', connectionName: '' });
  const credentials = providerCredential(target.provider);
  if (!credentials) {
    return Response.json(
      { error: { message: `Chưa cấu hình API key cho provider "${target.provider}"` } },
      { status: 401 },
    );
  }

  const realTarget = buildUpstreamTarget(sourceFormat, model, credentials);

  const stream = body.stream === true;

  let translated: Record<string, unknown>;
  try {
    translated = translateBody(
      sourceFormat,
      realTarget.upstreamFormat === 'ollama' ? 'ollama' : realTarget.upstreamFormat,
      realTarget.upstreamModelId,
      body,
      stream,
      credentials,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return Response.json({ error: { message: msg } }, { status: 400 });
  }

  // Tool schema của Claude bắt buộc có `type` — provider nghiêm ngặt reject khi thiếu.
  if (realTarget.upstreamFormat === 'claude' && Array.isArray(translated.tools)) {
    translated.tools = defaultClaudeToolType(translated.tools);
  }
  translated.model = stripThinkingSuffix(realTarget.upstreamModelId);

  const streamController = createStreamController({
    provider: realTarget.provider,
    model: realTarget.modelId,
    onDisconnect: () => {
      // client ngắt kết nối — không cần làm gì thêm trong bản rút gọn
    },
    log: {},
  });

  let upstream: Response;
  try {
    upstream = await callUpstream(realTarget, translated, stream, streamController.signal, credentials);
  } catch (e) {
    const isAbort = e instanceof Error && e.name === 'AbortError';
    return Response.json(
      { error: { message: isAbort ? 'Request bị hủy' : e instanceof Error ? e.message : String(e) } },
      { status: isAbort ? 499 : 502 },
    );
  }

  if (!upstream.ok) {
    const text = await upstream.text().catch(() => '');
    return Response.json(
      { error: { message: `Upstream ${upstream.status}: ${text.slice(0, 500)}` } },
      { status: upstream.status },
    );
  }

  if (!stream) {
    const upstreamFormat = realTarget.upstreamFormat;
    const raw = await upstream.json();

    // Ollama non-stream trả body kiểu chat.completion riêng (message.content),
    // không phải chunk — cần converter riêng.
    const openaiBody = upstreamFormat === 'ollama' ? ollamaBodyToOpenAI(raw) : raw;

    if (sourceFormat === 'openai') {
      // Client OpenAI: upstream openai trả nguyên; upstream claude → dịch sang openai.
      if (upstreamFormat === 'claude') {
        return Response.json(claudeMessageToOpenAICompletion(openaiBody), {
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return Response.json(openaiBody, { headers: { 'Content-Type': 'application/json' } });
    }

    // Client Anthropic: upstream claude trả nguyên; upstream openai/ollama → sang claude.
    if (upstreamFormat === 'claude') {
      return Response.json(openaiBody, { headers: { 'Content-Type': 'application/json' } });
    }
    return Response.json(openAICompletionToClaudeMessage(openaiBody), {
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Streaming: dịch chunk SSE của upstream về format client.
  const upstreamFormat = realTarget.upstreamFormat;
  const reader = upstream.body?.getReader();
  if (!reader) {
    return Response.json({ error: { message: 'Upstream không trả về stream' } }, { status: 502 });
  }

  const state = initState(sourceFormat);
  const encoder = new TextEncoder();

  const sseStream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          if (upstreamFormat === 'ollama') {
            // Ollama stream là NDJSON: mỗi dòng là 1 object JSON, không phải SSE.
            let nl: number;
            while ((nl = buffer.indexOf('\n')) !== -1) {
              const line = buffer.slice(0, nl).trim();
              buffer = buffer.slice(nl + 1);
              if (!line) continue;
              const out = convertOllamaLine(line, sourceFormat, state);
              if (out) controller.enqueue(encoder.encode(out));
            }
            continue;
          }

          // Tách theo event SSE (blank line là ranh giới event)
          let idx: number;
          while ((idx = buffer.indexOf('\n\n')) !== -1) {
            const rawEvent = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            const out = convertSseEvent(rawEvent, upstreamFormat, sourceFormat, state);
            if (out) controller.enqueue(encoder.encode(out));
          }
        }
        const tail = buffer.trim();
        if (tail) {
          const out =
            upstreamFormat === 'ollama'
              ? convertOllamaLine(tail, sourceFormat, state)
              : convertSseEvent(tail, upstreamFormat, sourceFormat, state);
          if (out) controller.enqueue(encoder.encode(out));
        }
        controller.close();
      } catch (e) {
        controller.error(e);
      } finally {
        try {
          await reader.cancel();
        } catch {
          // reader đã đóng
        }
      }
    },
  });

  return new Response(sseStream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

/**
 * Đổi 1 dòng NDJSON của Ollama sang event SSE cho client.
 * Ollama trả mỗi dòng là 1 object {message:{content}, done:false|true}.
 */
function convertOllamaLine(
  line: string,
  sourceFormat: SourceFormat,
  state: Record<string, unknown>,
): string | null {
  let chunk: Record<string, unknown>;
  try {
    chunk = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  // Ollama → OpenAI chunk (dùng đúng translator của 9Router)
  const openaiChunk = ollamaToOpenAIResponse(chunk, state);
  if (!openaiChunk) return null;

  if (sourceFormat === 'openai') {
    return `data: ${JSON.stringify(openaiChunk)}\n\n`;
  }

  // Ollama → OpenAI → Claude
  const claudeChunks = translateResponse('openai', 'claude', openaiChunk, state);
  const list = Array.isArray(claudeChunks) ? claudeChunks : claudeChunks ? [claudeChunks] : [];
  if (!list.length) return null;
  return list.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('');
}

/**
 * Đổi 1 event SSE của upstream sang event SSE cho client.
 * Nếu không cần dịch → trả nguyên event.
 */
function convertSseEvent(
  rawEvent: string,
  upstreamFormat: 'openai' | 'claude' | 'ollama',
  sourceFormat: SourceFormat,
  state: Record<string, unknown>,
): string | null {
  if (upstreamFormat === sourceFormat) {
    return rawEvent.endsWith('\n') ? rawEvent : `${rawEvent}\n\n`;
  }

  // Tách data: payload JSON nằm sau "data: "
  const dataLines: string[] = [];
  for (const line of rawEvent.split('\n')) {
    if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return null;

  const data = dataLines.join('\n');
  if (data === '[DONE]') return 'data: [DONE]\n\n';

  let chunk: unknown;
  try {
    chunk = JSON.parse(data);
  } catch {
    return null;
  }

  const converted = translateResponse(upstreamFormat, sourceFormat, chunk, state);
  const list = Array.isArray(converted) ? converted : converted ? [converted] : [];
  if (!list.length) return null;

  return list
    .map((c) => `data: ${JSON.stringify(c)}\n\n`)
    .join('');
}
