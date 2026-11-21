// Registry chỉ giữ provider đang dùng (ollama, glm).
// Bản gốc 9Router import tĩnh 123 entry — không cần cho bản rút gọn.
import ollama from "./ollama.js";
import glm from "./glm.js";

export default [ollama, glm];
