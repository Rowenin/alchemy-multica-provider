import { Redacted } from "effect";
import type { AgentMcpConfig, McpServerConfig } from "./Api.ts";

/** Wrap a shared server entry or an inline agent MCP document as a secret input. */
export function make(config: McpServerConfig): Redacted.Redacted<McpServerConfig>;
export function make(config: AgentMcpConfig): Redacted.Redacted<AgentMcpConfig>;
export function make(config: McpServerConfig | AgentMcpConfig) {
  return Redacted.make(config);
}
