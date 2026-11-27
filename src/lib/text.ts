/** Splits text on a capturing pattern, keeping each piece's offset so it can key a React list. */
export function tokens(text: string, pattern: RegExp): Array<{ part: string; at: number }> {
  let at = 0;
  return text.split(pattern).map((part) => {
    const piece = { part, at };
    at += part.length;
    return piece;
  });
}
