// Dispatcher executor — rút gọn từ 9Router.
// Bản gốc import 28 executor chuyên biệt (codex, cursor, kiro, gemini-cli…).
// Ở đây chỉ còn provider ollama + glm, cả hai đều đi qua DefaultExecutor
// (generic OpenAI-compatible) nên không cần executor chuyên biệt nào.
import { DefaultExecutor } from "./default.js";
import { BaseExecutor } from "./base.js";

const defaultCache = new Map();

export function getExecutor(provider) {
  if (!defaultCache.has(provider)) {
    defaultCache.set(provider, new DefaultExecutor(provider));
  }
  return defaultCache.get(provider);
}

export function hasSpecializedExecutor(provider) {
  return false;
}

export { BaseExecutor, DefaultExecutor };
