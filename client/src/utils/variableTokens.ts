/** A `{{name}}` in a text: the trimmed name, and where the token starts and ends (offsets, braces included). */
export interface VariableToken { name: string; start: number; end: number }

export const variableTokens = (text: string): VariableToken[] =>
  [...text.matchAll(/\{\{([^{}]+)\}\}/g)].map((m) => ({ name: m[1].trim(), start: m.index!, end: m.index! + m[0].length })).filter((t) => t.name);

/** The token at `offset`. Its edges count as inside; between two tokens that touch, the one that starts there wins. */
export const tokenAt = (tokens: VariableToken[], offset: number): VariableToken | undefined =>
  tokens.find((t) => offset >= t.start && offset < t.end) ?? tokens.find((t) => offset === t.end);
