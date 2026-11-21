import { OPENAI_BLOCK } from "../schema/index.js";

// Collapse an OpenAI content-part array: a lone text part becomes a plain string,
// otherwise the array is returned as-is. Matches existing translator behavior.
export function collapseTextParts(parts) {
  return parts.length === 1 && parts[0].type === OPENAI_BLOCK.TEXT ? parts[0].text : parts;
}

// Gom các content part dạng text trong một mảng thành chuỗi.
// Chuyển từ 9Router translator/formats/gemini.js — hàm này không phụ thuộc
// Gemini, chỉ dùng chung shape content part của OpenAI.
export function extractTextContent(content, separator = "") {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.filter((c) => c.type === OPENAI_BLOCK.TEXT).map((c) => c.text).join(separator);
  }
  return "";
}
