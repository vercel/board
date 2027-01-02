// A copy of Vercel's API's own text fold, which its search matches with; `test/text-fold-vectors.json` is shared with
// it byte for byte.

/**
 * Case-folds text the way the index's trigram analyzer does: one code point at
 * a time, then final sigma (ς) to σ, as the analyzer's `final_sigma` char
 * filter does. `toLowerCase()` maps U+0130 to `i` plus a combining dot, while
 * the engine maps it to a plain `i`.
 */
export function foldText(s: string): string {
  // ASCII is the common case and takes the native path: no İ or ς can appear, so `toLowerCase`
  // (a no-op scan for lowercase text) is the whole fold. For Unicode, pre-map İ to i to avoid its
  // two-code-point expansion, lowercase once, then map ς back to σ as the final_sigma filter does.
  let t = s.indexOf('İ') >= 0 ? s.replaceAll('İ', 'i') : s
  t = t.toLowerCase()
  return t.indexOf('ς') >= 0 ? t.replaceAll('ς', 'σ') : t
}

export function matchesText(message: string, query: string): boolean {
  return foldText(message).includes(foldText(query))
}
