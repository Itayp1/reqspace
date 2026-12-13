/**
 * Safely strips single-line (//) and multi-line (/* * /) comments from a JSON string.
 * It ignores comment-like strings inside JSON string literals.
 */
export function stripJsonComments(jsonString: string): string {
  // Regex matches: 
  // 1. JSON String literal (capturing group 1)
  // 2. Multi-line comment (capturing group 3)
  // 3. Single-line comment (capturing group 4)
  const regex = /("([^"\\]|\\.)*")|(\/\*[\s\S]*?\*\/)|(\/\/.*$)/gm;
  return jsonString.replace(regex, (_match, stringLiteral, _innerString, multiLineComment, singleLineComment) => {
    if (multiLineComment || singleLineComment) {
      return ''; // Strip the comment
    }
    return stringLiteral; // Keep the string literal intact
  });
}

/** A JSON string literal, or a `{{variable}}` outside one (a number or true/false the variable gives when sent). */
const STRING_OR_VAR = /("(?:[^"\\\n]|\\.)*")|\{\{[^{}\n]*\}\}/g;

/** Where the `{{variable}}` tokens outside strings are: [start, end) offsets. */
export function unquotedVariables(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of text.matchAll(STRING_OR_VAR)) if (!m[1]) out.push([m.index!, m.index! + m[0].length]);
  return out;
}

/** The text with each `{{variable}}` outside a string as a number of the same length, so JSON checks pass. */
export function maskJsonVariables(text: string): string {
  return text.replace(STRING_OR_VAR, (all, str) => (str ? str : '0'.padEnd(all.length)));
}

/** Beautify JSON that may hold `{{variable}}` tokens outside strings: they are kept as written. Throws on invalid JSON. */
export function beautifyJsonWithVariables(text: string): string {
  const tokens: string[] = [];
  const placed = stripJsonComments(text).replace(STRING_OR_VAR, (all, str) => (str ? str : `"\\u0000${tokens.push(all) - 1}\\u0000"`));
  return JSON.stringify(JSON.parse(placed), null, 2).replace(/"\\u0000(\d+)\\u0000"/g, (_m, i) => tokens[+i]);
}
