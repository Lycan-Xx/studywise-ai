import ReactMarkdown from 'react-markdown';
import { remarkMathPlugins, rehypeMathPlugins } from '@/lib/math';

/** One line of text that may contain $…$ formulas (questions, options) */
export function MathText({ children }: { children: string }) {
  if (!children?.includes('$')) return <>{children}</>;
  return (
    <ReactMarkdown remarkPlugins={remarkMathPlugins} rehypePlugins={rehypeMathPlugins} components={{ p: ({ children }) => <>{children}</> }}>
      {children}
    </ReactMarkdown>
  );
}
