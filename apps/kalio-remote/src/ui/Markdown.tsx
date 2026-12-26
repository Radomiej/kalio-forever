import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const components: Components = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>,
  // Loading a remote picture would tell its server that this chat was opened.
  img: ({ alt }) => <span className="muted">[Image{alt ? `: ${alt}` : ''}]</span>,
  table: ({ children }) => <div className="table-scroll"><table>{children}</table></div>,
};

export function Markdown({ text }: { text: string }) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{text}</ReactMarkdown></div>;
}
