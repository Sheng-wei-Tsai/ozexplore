// Older regional packs preserve chemical-symbol casing (for example, "Au").
export function matchesCommodity(symbols: string[], filter: string) {
  return !filter || symbols.some(symbol => symbol.trim().toUpperCase() === filter.toUpperCase());
}
