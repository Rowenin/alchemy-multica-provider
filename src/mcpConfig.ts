import { Redacted } from "effect";
import type { McpServerConfig } from "./Api.ts";

/** Wrap an MCP server's configuration as a secret input. */
export function make(config: McpServerConfig): Redacted.Redacted<McpServerConfig> {
  return Redacted.make(config);
}
