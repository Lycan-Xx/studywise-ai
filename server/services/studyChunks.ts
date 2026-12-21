/** Paragraph-aligned pieces small enough for one reply */
export function splitChunks(text: string, max = 6000): string[] {
  const chunks: string[] = [];
  let cur = '';
  for (let para of text.split(/\n{2,}/)) {
    while (para.length > max) {
      const cut = para.lastIndexOf('\n', max);
      const at = cut > max / 2 ? cut : max;
      if (cur) {
        chunks.push(cur);
        cur = '';
      }
      chunks.push(para.slice(0, at));
      para = para.slice(at);
    }
    if (cur && cur.length + para.length > max) {
      chunks.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}\n\n${para}` : para;
  }
  if (cur.trim()) chunks.push(cur);
  return chunks;
}
