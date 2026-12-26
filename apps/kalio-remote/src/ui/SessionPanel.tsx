import { useLayoutEffect, useRef } from 'react';
import { ArrowLeft, ChevronRight, GitBranch, LoaderCircle, MessageSquare, TriangleAlert, Wrench } from 'lucide-react';
import type { Message, SessionSnapshot } from '../protocol';
import { EmptyState } from './EmptyState';
import { Markdown } from './Markdown';
import { ReadableValue } from './RunDetails';

const OPEN_RESULT_CHARS = 400;
const NEAR_END_PX = 80;

function toolContent(content: string) {
  try {
    const value: unknown = JSON.parse(content);
    return <ReadableValue value={value}/>;
  } catch {
    return <p>{content}</p>;
  }
}
function MessageItem({ message }: { message: Message }) {
  const time = message.createdAt && <time>{new Date(message.createdAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</time>;
  if (message.role === 'tool_call' || message.role === 'tool_result') return <article className="message tool-message">
    <details open={message.content.length <= OPEN_RESULT_CHARS}>
      <summary><ChevronRight size={14} aria-hidden className="disclosure"/><Wrench size={12} aria-hidden/>{message.role === 'tool_call' ? 'Tool call' : 'Tool result'}{time}</summary>
      {toolContent(message.content)}
    </details>
  </article>;
  if (message.role === 'system') return <article className="message system-message"><TriangleAlert size={16} aria-hidden/><p>{message.content}</p>{time}</article>;
  const own = message.role === 'user';
  return <article className={'message ' + (own ? 'from-user' : 'from-kalio')}>
    <span className="message-role">{own ? 'You' : 'Kalio'}{time}</span>
    {own ? <p>{message.content}</p> : <Markdown text={message.content}/>}
  </article>;
}

export function SessionPanel({ session, live = true, error, onGraph, onBack }: { session: SessionSnapshot | null; live?: boolean; error?: string; onGraph: () => void; onBack: () => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const followEnd = useRef(true);
  // Follow new replies like a chat, unless the reader scrolled up.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && followEnd.current) element.scrollTop = element.scrollHeight;
  }, [session]);
  const messages = session?.messages.filter(message => message.content.trim()) ?? [];
  const hasGraph = session && session.graph.reason !== 'no_architecture_run';
  return <section className="detail-panel">
    <div className="panel-title">
      <button className="icon-button" aria-label="Back to chats" onClick={onBack}><ArrowLeft size={20}/></button>
      <h2>{session?.title ?? (error ? 'Chat unavailable' : 'Loading chat…')}</h2>
      {hasGraph && <button className="subtle-button" onClick={onGraph}><GitBranch size={14} aria-hidden/> Graph</button>}
    </div>
    {!session ? <EmptyState icon={error ? TriangleAlert : LoaderCircle} title={error ?? 'Waiting for Kalio'}/> :
      <div className="messages" ref={scroller} onScroll={event => {
        const element = event.currentTarget;
        followEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_END_PX;
      }}>
        {session.omittedMessages && <p className="history-note">{session.omittedMessages} earlier {session.omittedMessages === 1 ? 'message is' : 'messages are'} available in Kalio.</p>}
        {messages.map(message => <MessageItem key={message.id} message={message}/>)}
        {messages.length === 0 && !session.active && <EmptyState icon={MessageSquare} title="No messages yet"/>}
        {session.active && live && <p className="working" role="status"><LoaderCircle size={14} aria-hidden/> Kalio is working…</p>}
      </div>}
  </section>;
}
