/** An environment's color and "ask before sending" (environment-color-spec). Null = No color / Never. Also used by the client. */
export const ENV_COLORS = ['red', 'yellow', 'green', 'blue', 'purple', 'pink'] as const;
export const ASK_MODES = ['changes', 'all'] as const;
export type EnvColor = typeof ENV_COLORS[number];
export type AskMode = typeof ASK_MODES[number];
export interface EnvSettings { color?: EnvColor | null; askBeforeSend?: AskMode | null }

/** The two fields from an untrusted row (a file, a copy): a value that is missing or unknown is left out. */
export function pickEnvSettings(row: any): { color?: EnvColor; askBeforeSend?: AskMode } {
  return {
    ...(ENV_COLORS.includes(row?.color) ? { color: row.color } : {}),
    ...(ASK_MODES.includes(row?.askBeforeSend) ? { askBeforeSend: row.askBeforeSend } : {}),
  };
}
