// Constants dùng chung — rút gọn từ 9Router (config/appConstants.js).
// Bản gốc 237 dòng, phụ thuộc package.json + nhiều provider không dùng.
// Giữ lại đúng những gì translator/cloaking/tokenRefresh cần.
import { PROVIDER_OAUTH } from "./providers.js";

export const CLAUDE_SYSTEM_PROMPT = "You are Claude Code, Anthropic's official CLI for Claude.";

// Suffix thêm vào tên tool khi provider yêu cầu cloaking (chống ban).
export const CLAUDE_TOOL_SUFFIX = "_ide";

// Tool mặc định của Claude Code — giữ làm decoy, tool client khác bị đổi tên.
export const CC_DEFAULT_TOOLS = new Set([
  "Task",
  "TaskOutput",
  "TaskStop",
  "TaskCreate",
  "TaskGet",
  "TaskUpdate",
  "TaskList",
  "Bash",
  "Glob",
  "Grep",
  "Read",
  "Edit",
  "Write",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "AskUserQuestion",
  "Skill",
  "EnterPlanMode",
  "ExitPlanMode",
]);

// Provider không dùng OAuth trong bản rút gọn (ollama + glm đều dùng API key).
export const OAUTH_ENDPOINTS = {};

// Header helper của Kimi — bản rút gọn không có provider Kimi nên trả về rỗng.
export function buildKimiHeaders() {
  return {};
}

// Lead time (ms) trước khi hết hạn để refresh token — rút gọn từ registry oauth.refreshLeadMs.
export const REFRESH_LEAD_MS = Object.fromEntries(
  Object.entries(PROVIDER_OAUTH)
    .filter(([, o]) => o.refreshLeadMs)
    .map(([id, o]) => [id, o.refreshLeadMs])
);
