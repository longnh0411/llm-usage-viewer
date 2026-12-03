//! Danh mục model router — port từ lib/router/model-catalog.ts.
//! Model client gọi dạng `<provider>/<model>` (`glm/glm-5.3-flash`) hoặc chỉ model id.

use crate::router::executor::ProviderId;
use crate::router::translator::UpstreamFormat;

pub struct AuthDescriptor {
    pub header: &'static str,
    pub scheme: AuthScheme,
}

#[derive(Clone, Copy)]
pub enum AuthScheme {
    Bearer,
    Raw,
}

pub struct RouterModel {
    pub id: &'static str,
    pub name: &'static str,
}

pub struct RouterProvider {
    pub id: ProviderId,
    pub label: &'static str,
    pub base_url: &'static str,
    pub url_suffix: &'static str,
    pub format: UpstreamFormat,
    pub auth: AuthDescriptor,
    pub headers: &'static [(&'static str, &'static str)],
    pub models: &'static [RouterModel],
}

/// Ollama Cloud: endpoint native /api/chat (format ollama), auth bearer.
pub static OLLAMA: RouterProvider = RouterProvider {
    id: ProviderId::Ollama,
    label: "Ollama Cloud",
    base_url: "https://ollama.com/api/chat",
    url_suffix: "",
    format: UpstreamFormat::Ollama,
    auth: AuthDescriptor { header: "Authorization", scheme: AuthScheme::Bearer },
    headers: &[],
    models: &[
        RouterModel { id: "glm-5.3-flash:cloud", name: "GLM 5.3 Flash (cloud)" },
        RouterModel { id: "deepseek-v4.1-flash:1017-cloud", name: "DeepSeek V4.1 Flash (cloud)" },
        RouterModel { id: "deepseek-v4-flash:0731-cloud", name: "DeepSeek V4 Flash (cloud)" },
        RouterModel { id: "minimax-m3.1-flash:cloud", name: "MiniMax M3.1 Flash (cloud)" },
        RouterModel { id: "glm-5.2:cloud", name: "GLM 5.2 (cloud)" },
        RouterModel { id: "kimi-k2.7-code:cloud", name: "Kimi K2.7 Code (cloud)" },
        RouterModel { id: "minimax-m3", name: "MiniMax M3" },
        RouterModel { id: "minimax-m2.5", name: "MiniMax M2.5" },
        RouterModel { id: "glm-5.1:cloud", name: "GLM 5.1 (cloud)" },
    ],
};

/// GLM (Z.ai): catalog mặc định — endpoint anthropic; endpoint openai chọn qua
/// glm_endpoint_for() theo format client để khỏi dịch format vô ích.
pub static GLM: RouterProvider = RouterProvider {
    id: ProviderId::Glm,
    label: "GLM Coding",
    base_url: "https://api.z.ai/api/anthropic/v1/messages",
    url_suffix: "?beta=true",
    format: UpstreamFormat::Claude,
    auth: AuthDescriptor { header: "x-api-key", scheme: AuthScheme::Raw },
    headers: &[
        ("anthropic-version", "2023-06-01"),
        ("anthropic-beta", "context-1m-2025-08-07,prompt-caching-2024-07-31"),
    ],
    models: &[
        RouterModel { id: "glm-5.3-flash", name: "GLM 5.3 Flash (Vision)" },
        RouterModel { id: "glm-5.3", name: "GLM 5.3" },
        RouterModel { id: "glm-5.2", name: "GLM 5.2" },
        RouterModel { id: "glm-5.1", name: "GLM 5.1" },
        RouterModel { id: "glm-5", name: "GLM 5" },
        RouterModel { id: "glm-4.7", name: "GLM 4.7" },
    ],
};

pub const ROUTER_PROVIDERS: [(&str, &RouterProvider); 2] = [("ollama", &OLLAMA), ("glm", &GLM)];

/// Endpoint GLM theo format client: claude → anthropic endpoint (Bearer),
/// openai → coding endpoint (Bearer).
pub struct GlmEndpoint {
    pub base_url: &'static str,
    pub url_suffix: &'static str,
    pub format: UpstreamFormat,
    pub auth: AuthDescriptor,
    pub headers: &'static [(&'static str, &'static str)],
}

pub fn glm_endpoint_for(source: crate::router::translator::SourceFormat) -> GlmEndpoint {
    use crate::router::translator::SourceFormat;
    match source {
        SourceFormat::Claude => GlmEndpoint {
            base_url: "https://api.z.ai/api/anthropic/v1/messages",
            url_suffix: "?beta=true",
            format: UpstreamFormat::Claude,
            // GLM coding plan dùng token OAuth → header Bearer (cả Bearer lẫn
            // x-api-key đều được upstream chấp nhận).
            auth: AuthDescriptor { header: "Authorization", scheme: AuthScheme::Bearer },
            headers: &[
                ("anthropic-version", "2023-06-01"),
                ("anthropic-beta", "context-1m-2025-08-07,prompt-caching-2024-07-31"),
            ],
        },
        SourceFormat::Openai => GlmEndpoint {
            base_url: "https://api.z.ai/api/coding/paas/v4/chat/completions",
            url_suffix: "",
            format: UpstreamFormat::Openai,
            auth: AuthDescriptor { header: "Authorization", scheme: AuthScheme::Bearer },
            headers: &[],
        },
    }
}

pub struct ResolvedModel {
    pub provider: ProviderId,
    /// id model phía provider
    pub model_id: String,
    /// model id gửi lên upstream
    pub upstream_model_id: String,
    pub provider_config: &'static RouterProvider,
}

/// Tách model string: `provider/model` (đầy đủ) hoặc dò model id trong list từng provider.
pub fn resolve_model(model_input: &str) -> Option<ResolvedModel> {
    let raw = model_input.trim();
    if raw.is_empty() {
        return None;
    }

    if let Some(slash) = raw.find('/') {
        if slash > 0 {
            let provider_id = raw[..slash].to_lowercase();
            let model_id = &raw[slash + 1..];
            let provider_config = ROUTER_PROVIDERS
                .iter()
                .find(|(id, _)| *id == provider_id)
                .map(|(_, p)| *p)?;
            if model_id.is_empty() {
                return None;
            }
            return Some(ResolvedModel {
                provider: provider_config.id,
                model_id: model_id.to_string(),
                upstream_model_id: model_id.to_string(),
                provider_config,
            });
        }
    }

    for (_, provider_config) in ROUTER_PROVIDERS {
        if let Some(hit) = provider_config.models.iter().find(|m| m.id == raw) {
            return Some(ResolvedModel {
                provider: provider_config.id,
                model_id: hit.id.to_string(),
                upstream_model_id: hit.id.to_string(),
                provider_config,
            });
        }
    }
    None
}
