// Single source: build PROVIDERS + PROVIDER_MODELS from registry/{id}.js.
// Rút gọn từ 9Router: chỉ giữ entry trong registry/index.js (ollama, glm),
// bỏ phần media/TTS/OAuth vì bản rút gọn chỉ phục vụ chat proxy.
import REGISTRY from "./registry/index.js";
import { PROVIDER_DEFAULTS } from "./schema.js";
import { normalizeModel } from "./models/schema.js";

const OAUTH_INJECT_FIELDS = ["clientId", "clientSecret", "tokenUrl"];

function buildTransport(transport, oauth) {
  const t = { ...transport };
  if (!t.format) t.format = PROVIDER_DEFAULTS.format;
  if (oauth) {
    for (const f of OAUTH_INJECT_FIELDS) {
      if (t[f] === undefined && oauth[f] !== undefined) {
        t[f] = oauth[f];
      }
    }
  }
  return t;
}

export const PROVIDERS = {};
export const PROVIDER_MODELS = {};
export const PROVIDER_OAUTH = {};
export const PROVIDER_MEDIA = {};

for (const entry of REGISTRY) {
  if (entry.transport) {
    PROVIDERS[entry.id] = buildTransport(entry.transport, entry.oauth);
    if (entry.transports) PROVIDERS[entry.id].transports = entry.transports;
  }
  if (entry.models !== undefined) {
    PROVIDER_MODELS[entry.alias || entry.id] = entry.models.map(normalizeModel);
  }
  if (entry.oauth) PROVIDER_OAUTH[entry.id] = entry.oauth;
}
