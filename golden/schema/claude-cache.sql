CREATE TABLE session (
  id text primary key, parent_id text, directory text, title text,
  time_created integer, time_updated integer, time_archived integer, task_type text);

CREATE TABLE model_usage (
  id text, session_id text, turn_id text, query_source text, provider_id text, model_id text,
  agent text, task_type text, status text, started_at integer, completed_at integer,
  tool_call_count integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer);

CREATE TABLE tool_usage (
  id text, session_id text, turn_id text, tool_call_id text, tool_name text,
  status text, started_at integer, duration_ms integer, output_bytes integer);

CREATE TABLE file_msg (
  src_path text, session_id text, message_id text, turn_id text, model_id text,
  started_at integer, tool_call_count integer,
  input_tokens integer, output_tokens integer, reasoning_tokens integer,
  cache_read integer, cache_write integer, synced integer not null default 0,
  PRIMARY KEY (src_path, message_id));

CREATE TABLE file_tool (
  src_path text, session_id text, turn_id text, tool_call_id text, tool_name text,
  started_at integer, synced integer not null default 0,
  PRIMARY KEY (src_path, turn_id, tool_call_id));

CREATE TABLE parsed_file (
  path text primary key, session_id text, size integer, mtime_ms real,
  read_pos integer, carry blob, title text, first_user_title text, cwd text,
  created integer, updated integer);

CREATE INDEX mu_started_idx ON model_usage(started_at);

CREATE INDEX mu_session_idx ON model_usage(session_id);

CREATE INDEX tool_session_idx ON tool_usage(session_id);

CREATE INDEX fm_path_idx ON file_msg(src_path);

CREATE INDEX ft_path_idx ON file_tool(src_path);

CREATE INDEX fm_unsynced_idx ON file_msg(synced, src_path);

CREATE INDEX ft_unsynced_idx ON file_tool(synced, src_path);
