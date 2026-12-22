/** Small, deterministic page-level settings search. No native calls. */
export function matchesSettingsPage(query: string, ...fields: string[]): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const haystack = fields.join(" ").toLowerCase();
  return terms.every(term => haystack.includes(term));
}
