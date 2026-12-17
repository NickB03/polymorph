// Client-safe: no server imports. The client uses these names to route
// subagent tool parts to the calm status line instead of the research buffer.
export const SUBAGENT_TOOL_NAMES = ['webResearcher'] as const

export type SubagentToolName = (typeof SUBAGENT_TOOL_NAMES)[number]

export function isSubagentToolName(name: string): name is SubagentToolName {
  return (SUBAGENT_TOOL_NAMES as readonly string[]).includes(name)
}
