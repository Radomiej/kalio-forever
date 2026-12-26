import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import { useSessionStore, type AgentTurn } from '../../../store/sessionStore';
import { registerMissedMessageReload } from './useChatSocketEvents.missedMessages';

const mocks = vi.hoisted(() => ({ handlers: new Map<string, (payload: unknown) => void>(), fetchWindow: vi.fn() }));
vi.mock('../../../services/eventBus', () => {
  const on = (name: string) => (handler: (payload: unknown) => void) => { mocks.handlers.set(name, handler); return () => mocks.handlers.delete(name); };
  return { eventBus: { onAgentStart: on('start'), onAgentDone: on('done'), onReconnect: on('reconnect') } };
});
vi.mock('../sessionHistoryApi', async (original) => ({ ...await original<object>(), fetchSessionHistoryWindow: mocks.fetchWindow }));
vi.mock('../../../services/apiClient', () => ({ apiClient: { get: vi.fn().mockResolvedValue({ data: [] }) } }));

const user: ChatMessage = { id: 'u1', sessionId: 's', role: 'user', content: 'Hi', createdAt: 1 };
const answer = (content: string): ChatMessage => ({ id: 'a1', sessionId: 's', role: 'assistant', content, turnId: 't1', promptMessageId: 'u1', createdAt: 2 });
const fire = (name: string, payload: unknown = {}) => mocks.handlers.get(name)?.(payload);
const shown = () => useSessionStore.getState().getSessionMessages('s').map((message) => message.content);

describe('messages this tab has missed', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState(useSessionStore.getInitialState(), true);
    useSessionStore.setState({ activeSessionId: 's', sessions: [{ id: 's', personaId: 'p', title: 'Chat', createdAt: 1, updatedAt: 1 }], hydratedSessionIds: { s: true } });
    useSessionStore.getState().setMessages([user, answer('...the ending.')], 's');
    mocks.fetchWindow.mockResolvedValue({ messages: [user, answer('The whole answer with the ending.')], meta: { hasMore: false } });
    registerMissedMessageReload();
  });

  it('F2: after F5 in the middle of an answer, the whole answer is shown when the turn ends', async () => {
    fire('done', { sessionId: 's', turnId: 't1' });
    await vi.waitFor(() => expect(shown()).toEqual(['Hi', 'The whole answer with the ending.']));
  });

  it('F2: a connection lost during the turn counts as missed text too', async () => {
    fire('start', { sessionId: 's', turnId: 't1', promptMessageId: 'u1' });
    fire('reconnect');
    fire('done', { sessionId: 's', turnId: 't1' });
    await vi.waitFor(() => expect(shown()).toContain('The whole answer with the ending.'));
  });

  it('X2: a message sent from the phone appears when its turn starts', async () => {
    mocks.fetchWindow.mockResolvedValue({ messages: [user, answer('x'), { ...user, id: 'phone', content: 'From the phone', createdAt: 3 }], meta: { hasMore: false } });
    fire('start', { sessionId: 's', turnId: 't2', promptMessageId: 'phone' });
    await vi.waitFor(() => expect(shown()).toContain('From the phone'));
  });

  it('asks for nothing when this tab saw the whole turn, or for a chat that is not open', () => {
    fire('start', { sessionId: 's', turnId: 't1', promptMessageId: 'u1' });
    fire('done', { sessionId: 's', turnId: 't1' });
    fire('done', { sessionId: 'other', turnId: 't9' });
    expect(mocks.fetchWindow).not.toHaveBeenCalled();
  });

  it('X2: a turn that already runs stays live while the message from the phone is loaded', async () => {
    mocks.fetchWindow.mockResolvedValue({ messages: [user, answer('x'), { ...user, id: 'phone', content: 'From the phone', createdAt: 3 },
      { ...answer('First step'), id: 'a2', turnId: 't2', promptMessageId: 'phone', createdAt: 4 }], meta: { hasMore: false } });
    fire('start', { sessionId: 's', turnId: 't2', promptMessageId: 'phone' });
    const live = { id: 't2', sessionId: 's', promptMessageId: 'phone', items: [], startedAt: 4, done: false } as AgentTurn;
    useSessionStore.getState().setAgentTurns([live], 's');
    await vi.waitFor(() => expect(shown()).toContain('From the phone'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(useSessionStore.getState().getSessionActiveTurnId('s')).toBe('t2');
    expect(useSessionStore.getState().getSessionAgentTurns('s').filter((turn) => turn.id === 't2')).toEqual([live]);
  });
});
