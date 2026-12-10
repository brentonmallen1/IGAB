/**
 * The text with its first letter in capitals: "weekly" → "Weekly", a list
 * of reasons joined into a sentence. The rest is left as it is.
 */
export function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}
