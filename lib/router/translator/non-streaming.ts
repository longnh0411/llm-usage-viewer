/**
 * Chuyển đổi response non-streaming giữa các format.
 *
 * Rút gọn từ 9Router (open-sse/handlers/chatCore/nonStreamingHandler.js):
 * phần dịch non-streaming dùng hàm riêng, KHÔNG dùng `translateResponse`
 * (hàm đó xử lý chunk SSE — cho ra `message_start`/`message_delta` thay vì
 * một message hoàn chỉnh).
 */
import { fromOpenAIFinish } from './concerns/finishReason.js';

type Json = Record<string, unknown>;

function parseToolArguments(value: unknown): unknown {
  if (!value) return {};
  if (typeof value === 'object') return value;
  try {
    return JSON.parse(String(value));
  } catch {
    return {};
  }
}

/** OpenAI `chat.completion` → Anthropic `message`. */
export function openAICompletionToClaudeMessage(responseBody: unknown): Json {
  const body = responseBody as Json;
  const choices = body?.choices as Json[] | undefined;
  if (!choices?.[0]) return body;

  const choice = choices[0];
  const message = (choice.message ?? {}) as Json;
  const content: Json[] = [];

  const reasoning = (message.reasoning_content ?? message.reasoning ?? '') as string;
  if (reasoning) content.push({ type: 'thinking', thinking: reasoning });

  const text = message.content;
  if (typeof text === 'string' && text.length > 0) content.push({ type: 'text', text });

  for (const tc of (message.tool_calls ?? []) as Json[]) {
    const fn = (tc.function ?? {}) as Json;
    content.push({
      type: 'tool_use',
      id: (tc.id as string) ?? `toolu_${Date.now()}_${content.length}`,
      name: (fn.name as string) ?? (tc.name as string) ?? '',
      input: parseToolArguments(fn.arguments ?? tc.arguments),
    });
  }

  if (content.length === 0) content.push({ type: 'text', text: '' });

  const usage = (body.usage ?? {}) as Json;
  return {
    id: String(body.id ?? `msg_${Date.now()}`).replace(/^chatcmpl-/, ''),
    type: 'message',
    role: 'assistant',
    model: body.model ?? 'unknown',
    content,
    stop_reason: fromOpenAIFinish(choice.finish_reason as string, 'claude'),
    stop_sequence: null,
    usage: {
      input_tokens: (usage.prompt_tokens as number) ?? (usage.input_tokens as number) ?? 0,
      output_tokens: (usage.completion_tokens as number) ?? (usage.output_tokens as number) ?? 0,
    },
  };
}

/** Anthropic `message` → OpenAI `chat.completion`. */
export function claudeMessageToOpenAICompletion(responseBody: unknown): Json {
  const body = responseBody as Json;
  if (!body?.content) return body;

  let textContent = '';
  let thinkingContent = '';
  const toolCalls: Json[] = [];

  for (const block of body.content as Json[]) {
    if (block.type === 'text') {
      textContent += (block.text as string) ?? '';
    } else if (block.type === 'thinking') {
      thinkingContent += (block.thinking as string) ?? '';
    } else if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
      });
    }
  }

  const message: Json = { role: 'assistant' };
  if (textContent) message.content = textContent;
  if (thinkingContent) message.reasoning_content = thinkingContent;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  if (!message.content && !message.tool_calls) message.content = '';

  let finishReason = (body.stop_reason as string) ?? 'stop';
  if (finishReason === 'end_turn') finishReason = 'stop';
  if (finishReason === 'tool_use') finishReason = 'tool_calls';

  const usage = (body.usage ?? {}) as Json;
  const result: Json = {
    id: `chatcmpl-${String(body.id ?? Date.now()).replace(/^msg_/, '')}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: body.model ?? 'unknown',
    choices: [{ index: 0, message, finish_reason: finishReason }],
  };

  const inputTokens = (usage.input_tokens as number) ?? 0;
  const outputTokens = (usage.output_tokens as number) ?? 0;
  result.usage = {
    prompt_tokens: inputTokens,
    completion_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens,
  };
  return result;
}
