/**
 * Splits an exam into AI calls small enough to finish: at most BATCH questions
 * each, and no more source text than the prompt keeps.
 */
export const BATCH = 15;
/** Below the 80k cut-off in the prompt builder, so no module is silently dropped */
const MAX_GROUP_CHARS = 70_000;

/** Share `total` in proportion to `weights` (largest remainder) */
export function share(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const exact = weights.map((w) => (total * w) / sum);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((a, b) => a + b, 0);
  exact
    .map((x, i) => ({ i, rest: x - out[i] }))
    .sort((a, b) => b.rest - a.rest)
    .forEach(({ i }) => {
      if (left > 0) {
        out[i]++;
        left--;
      }
    });
  return out;
}

export function batches(count: number): number[] {
  const out: number[] = [];
  for (let left = count; left > 0; left -= BATCH) out.push(Math.min(BATCH, left));
  return out;
}

/** Consecutive modules joined into texts that each fit one prompt */
export function groupContent(modules: Array<{ title: string; content: string }>): string[] {
  const groups: string[] = [];
  let cur = '';
  for (const m of modules) {
    const text = `## ${m.title}\n${m.content}`;
    if (cur && cur.length + text.length > MAX_GROUP_CHARS) {
      groups.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}\n\n${text}` : text;
  }
  if (cur) groups.push(cur);
  return groups;
}
