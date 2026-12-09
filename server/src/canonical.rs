//! Schema chuẩn nội bộ (canonical usage schema) mà MỌI adapter phải ép về.
//!
//! Tên bảng/cột lấy theo DB ZCode (nguồn đầu tiên) nhưng đây là hợp đồng
//! trung lập: ZCode, Claude Code, OpenCode, hay adapter khai báo về sau đều
//! dựng ra đúng các bảng này (SQLite in-memory) rồi `queries.rs`/UI đọc chung.
//!
//! Quy ước token: `input_tokens` = TỔNG context (gồm cache) để
//! `fresh = input_tokens − cache_read_input_tokens`.

/// DDL canonical schema — dùng chung cho mọi adapter.
pub const DDL: &str = r#"
CREATE TABLE session (
  id text primary key, parent_id text, directory text, title text,
  time_created integer, time_updated integer, time_archived integer, task_type text);
CREATE TABLE model_usage (
  id text, session_id text, turn_id text, query_source text, provider_id text, model_id text,
  agent text, task_type text, status text, started_at integer, completed_at integer,
  tool_call_count integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer,
  first_token_at integer, duration_ms integer, time_to_first_token_ms integer);
CREATE TABLE tool_usage (
  id text, session_id text, turn_id text, tool_call_id text, tool_name text,
  status text, started_at integer, duration_ms integer, output_bytes integer);
CREATE TABLE message (
  id text primary key, session_id text, sequence integer, data text);
CREATE TABLE part (
  id text primary key, message_id text, session_id text, sequence integer, data text);
CREATE INDEX mu_session_idx ON model_usage(session_id);
CREATE INDEX tool_session_idx ON tool_usage(session_id);
CREATE INDEX message_session_idx ON message(session_id);
CREATE INDEX part_session_idx ON part(session_id);
"#;
