/**
 * A name, isolated from the text around it (U+2068 FIRST STRONG ISOLATE … U+2069 POP
 * DIRECTIONAL ISOLATE), for text that is built as a string: a right-to-left name cannot
 * reorder the words and punctuation next to it. In a template, `<bdi>` does the same.
 * Display names cannot carry these two characters (`validDisplayName`). Review of
 * 2026-12-20, C11.
 */
export function isolate(name: string): string {
  return `⁨${name}⁩`;
}
