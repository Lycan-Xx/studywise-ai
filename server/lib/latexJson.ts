/**
 * Models often put LaTeX in JSON with single backslashes: "\text" then parses
 * as a tab + "ext". Double those backslashes inside $…$ before parsing.
 * Correctly escaped pairs, \" and \uXXXX are left alone.
 */
export function escapeLatexInJson(json: string): string {
  return json.replace(/\$[^$\n]+\$/g, (math) =>
    math.replace(/\\\\|\\(?=u[0-9a-fA-F]{4})|\\(?=[A-Za-z]{2}|[^"\\/bfnrtu])|\\/g, (m, offset: number) => {
      if (m === '\\\\') return m;
      const next = math.slice(offset + 1);
      if (/^u[0-9a-fA-F]{4}/.test(next)) return m;
      return /^([A-Za-z]{2}|[^"\\/bfnrtu])/.test(next) ? '\\\\' : m;
    })
  );
}
