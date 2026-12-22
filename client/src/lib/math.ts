import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
// Chemistry: \ce{…}
import 'katex/contrib/mhchem';

export const remarkMathPlugins = [remarkMath];
export const rehypeMathPlugins = [rehypeKatex];
