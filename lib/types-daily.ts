export interface DailyRow {
  /** YYYY-MM-DD theo timezone hiển thị */
  date: string;
  freshIn: number;
  cacheRead: number;
  output: number;
  reasoning: number;
  reqCount: number;
  /** riêng phần token của agent (task con) */
  agentFreshIn: number;
  /** số tool call trong bucket (SUM tool_call_count) */
  toolCalls: number;
}
