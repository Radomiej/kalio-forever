import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TelegramRelayService } from './telegram-relay.service';

const grammyMock = vi.hoisted(() => {
  const api = {
    deleteWebhook: vi.fn(async () => undefined),
    getMe: vi.fn(async () => ({ username: 'kalio_test_bot' })),
    sendMessage: vi.fn(async () => undefined),
    setMyCommands: vi.fn(async () => true),
  };

  const start = vi.fn(async (options?: { onStart?: () => void }) => {
    options?.onStart?.();
  });
  const stop = vi.fn(async () => undefined);
  const catchHandler = vi.fn(() => undefined);
  const command = vi.fn(() => undefined);
  const on = vi.fn(() => undefined);

  return { api, start, stop, catchHandler, command, on };
});

vi.mock('grammy', () => {
  class Bot {
    readonly api = grammyMock.api;
    readonly token: string;

    constructor(token: string) {
      this.token = token;
    }

    readonly start = grammyMock.start;
    readonly stop = grammyMock.stop;
    readonly catch = grammyMock.catchHandler;
    readonly command = grammyMock.command;
    readonly on = grammyMock.on;
  }

  return { Bot };
});

describe('TelegramRelayService', () => {
  type ReplyFn = (text: string, options?: { parse_mode: 'MarkdownV2' }) => Promise<void>;
  type Chat = { id: number; type: string };
  type TextContext = { chat: Chat; reply: ReplyFn };
  type CommandContext = { chat: Chat; reply: ReplyFn };
  type Handler = (ctx: { chat: Chat; reply: ReplyFn; match?: string; message?: { text?: string } }) => Promise<void>;

  const chat = (id: number, type = 'private'): Chat => ({ id, type });
  const handler = (name: string): Handler => {
    const calls = [...grammyMock.command.mock.calls, ...grammyMock.on.mock.calls] as unknown as Array<[string, Handler]>;
    return calls.filter(([event]) => event === name).at(-1)![1];
  };
  const linkAs = async (service: TelegramRelayService, id: number): Promise<void> => {
    await handler('register')({ chat: chat(id), reply: async () => undefined, match: service.getStatus().linkCode });
    expect(service.getStatus().chatIdRegistered).toBe(true);
  };

  const settings = {
    delete: vi.fn(async (_key?: string) => undefined),
    get: vi.fn(async (_key?: string): Promise<string | null> => null),
    set: vi.fn(async (_key?: string, _value?: string) => undefined),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    settings.get.mockReset().mockResolvedValue(null);
    settings.delete.mockReset().mockResolvedValue(undefined);
    grammyMock.api.getMe.mockResolvedValue({ username: 'kalio_test_bot' });
  });

  it('cleans up webhook state and publishes command metadata before polling starts', async () => {
    const service = new TelegramRelayService(settings as never);

    await service.connect('test-token');

    expect(grammyMock.api.deleteWebhook).toHaveBeenCalledOnce();
    expect(grammyMock.api.setMyCommands).toHaveBeenCalledWith([
      { command: 'start', description: 'Show connection status' },
      { command: 'register', description: 'Link this chat to Kalio' },
      { command: 'status', description: 'Show active sessions' },
      { command: 'stop', description: 'Stop all running sessions' },
      { command: 'approve', description: 'Approve a pending HITL request' },
      { command: 'cancel', description: 'Cancel a pending HITL request' },
      { command: 'help', description: 'Show available commands' },
    ]);
    expect(grammyMock.start).toHaveBeenCalledOnce();
    expect(grammyMock.api.deleteWebhook.mock.invocationCallOrder[0]).toBeLessThan(
      grammyMock.start.mock.invocationCallOrder[0],
    );
    expect(grammyMock.api.setMyCommands.mock.invocationCallOrder[0]).toBeLessThan(
      grammyMock.start.mock.invocationCallOrder[0],
    );
  });

  it('does not link a chat that only writes to the bot, and ignores channels', async () => {
    const service = new TelegramRelayService(settings as never);
    await service.connect('test-token');
    const reply = vi.fn(async () => undefined);

    await handler('message:text')({ chat: chat(42), reply, message: { text: 'hello' } });

    expect(grammyMock.on.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['message:text']);
    expect(settings.set).toHaveBeenCalledTimes(1); // only the token
    expect(service.getStatus().chatIdRegistered).toBe(false);
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('not linked yet'));
  });

  it.each(['register', 'start'])('links the chat that sends /%s with the code from Settings, once', async (command) => {
    const service = new TelegramRelayService(settings as never);
    await service.connect('test-token');
    const code = service.getStatus().linkCode!;
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{10}$/);
    const reply = vi.fn(async () => undefined);

    await handler(command)({ chat: chat(42), reply, match: ` ${code.toLowerCase()} ` });

    expect(settings.set).toHaveBeenCalledWith('relay.telegram.linked_chat_id', '42');
    expect(reply).toHaveBeenCalledWith('Linked. Kalio notifications will be sent to this chat.');
    expect(service.getStatus()).toStrictEqual({ connected: true, botUsername: 'kalio_test_bot', chatIdRegistered: true });
  });

  it('refuses wrong codes, codes in a group and the code of a replaced bot', async () => {
    const service = new TelegramRelayService(settings as never);
    await service.connect('test-token');
    const oldCode = service.getStatus().linkCode!;
    const reply = vi.fn(async () => undefined);
    for (const match of ['', 'WRONG', 'AAAAAAAAAA', 'żżżżż', `${oldCode}A`]) await handler('register')({ chat: chat(66), reply, match });
    await handler('register')({ chat: chat(-5, 'group'), reply, match: oldCode });
    expect(service.getStatus()).toMatchObject({ chatIdRegistered: false, linkCode: oldCode });
    expect(reply).toHaveBeenCalledTimes(1); // answers are rate limited

    await service.connect('other-token');
    await handler('register')({ chat: chat(66), reply, match: oldCode });
    expect(service.getStatus().chatIdRegistered).toBe(false);
    expect(service.getStatus().linkCode).not.toBe(oldCode);
  });

  it('gives a stranger no answer and no control once a chat is linked', async () => {
    const service = new TelegramRelayService(settings as never);
    const commandHandlers = {
      getStatus: vi.fn(async () => 'secret'), stopAll: vi.fn(async () => undefined),
      approveToolConfirmation: vi.fn(async () => 'ok'), cancelToolConfirmation: vi.fn(async () => 'ok'), handleApprovalReply: vi.fn(async () => 'ok'),
    };
    await service.connect('test-token');
    service.setCommandHandlers(commandHandlers);
    const usedCode = service.getStatus().linkCode!;
    await linkAs(service, 42);
    const reply = vi.fn(async () => undefined);

    for (const name of ['start', 'register', 'help', 'status', 'stop', 'approve', 'cancel', 'message:text']) {
      await handler(name)({ chat: chat(77), reply, match: name === 'register' ? usedCode : 'req-1', message: { text: 'approve req-1' } });
    }

    expect(reply).not.toHaveBeenCalled();
    for (const call of Object.values(commandHandlers)) expect(call).not.toHaveBeenCalled();
    await service.sendMessage('to the owner');
    expect(grammyMock.api.sendMessage).toHaveBeenCalledWith('42', 'to the owner', expect.anything());
  });

  it('does not trust a chat linked before codes existed, and tells it once', async () => {
    const stored = new Map([['relay.telegram.bot_token', 'test-token'], ['relay.telegram.chat_id', '99']]);
    settings.get.mockImplementation(async (key?: string) => stored.get(key!) ?? null);
    settings.delete.mockImplementation(async (key?: string) => { stored.delete(key!); return undefined; });
    grammyMock.api.sendMessage.mockRejectedValueOnce(new Error('blocked by user'));

    const service = new TelegramRelayService(settings as never);
    await service.onModuleInit();
    expect(service.getStatus()).toMatchObject({ connected: true, chatIdRegistered: false, linkCode: expect.any(String) });
    expect(grammyMock.api.sendMessage).toHaveBeenCalledWith('99', expect.stringContaining('one-time code'));

    await new TelegramRelayService(settings as never).onModuleInit();
    expect(grammyMock.api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it('keeps a verified link after a restart and offers a new code when saving fails', async () => {
    settings.get.mockImplementation(async (key?: string) => ({ 'relay.telegram.bot_token': 't', 'relay.telegram.linked_chat_id': '42' })[key!] ?? null);
    const restarted = new TelegramRelayService(settings as never);
    await restarted.onModuleInit();
    expect(restarted.getStatus()).toStrictEqual({ connected: true, botUsername: 'kalio_test_bot', chatIdRegistered: true });

    const service = new TelegramRelayService(settings as never);
    await service.connect('test-token');
    const code = service.getStatus().linkCode!;
    settings.set.mockRejectedValueOnce(new Error('database is locked'));
    await handler('register')({ chat: chat(42), reply: async () => undefined, match: code });
    expect(service.getStatus().chatIdRegistered).toBe(false);
    expect(service.getStatus().linkCode).not.toBe(code);
  });

  it('reports status, sends escaped messages, and clears persisted state on disconnect', async () => {
    const service = new TelegramRelayService(settings as never);

    await service.connect('test-token');

    expect(service.getStatus()).toStrictEqual({
      connected: true,
      botUsername: 'kalio_test_bot',
      chatIdRegistered: false,
      linkCode: expect.any(String),
    });

    await linkAs(service, 42);

    expect(service.getStatus()).toStrictEqual({
      connected: true,
      botUsername: 'kalio_test_bot',
      chatIdRegistered: true,
    });

    await service.sendMessage('Hello *world*');

    expect(grammyMock.api.sendMessage).toHaveBeenCalledWith('42', 'Hello \\*world\\*', {
      parse_mode: 'MarkdownV2',
    });

    await service.disconnect();

    expect(grammyMock.stop).toHaveBeenCalledOnce();
    settings.delete.mock.calls.splice(0, 2); // calls made by connect()
    expect(settings.delete).toHaveBeenNthCalledWith(1, 'relay.telegram.bot_token');
    expect(settings.delete).toHaveBeenNthCalledWith(2, 'relay.telegram.linked_chat_id');
    expect(service.getStatus()).toStrictEqual({
      connected: false,
      botUsername: undefined,
      chatIdRegistered: false,
    });
  });

  it('does not stay connected when telegram polling rejects after auto-start', async () => {
    settings.get
      .mockResolvedValueOnce('test-token')
      .mockResolvedValueOnce('42');
    grammyMock.start.mockImplementationOnce(
      () => Promise.reject(new Error('Conflict: terminated by other getUpdates request')),
    );

    const service = new TelegramRelayService(settings as never);

    await service.onModuleInit();
    await Promise.resolve();

    expect(service.getStatus()).toStrictEqual({
      connected: false,
      botUsername: undefined,
      chatIdRegistered: true,
    });
  });

  it('a new bot can be linked after the old one stopped by itself', async () => {
    settings.get.mockImplementation(async (key?: string) => (key?.includes('token') ? 'test-token' : key?.includes('unverified') ? null : '42'));
    grammyMock.start.mockImplementationOnce(() => Promise.reject(new Error('Conflict: terminated by other getUpdates request')));
    const service = new TelegramRelayService(settings as never);
    await service.onModuleInit();
    await vi.waitFor(() => expect(service.getStatus()).toMatchObject({ connected: false, chatIdRegistered: true }));

    await service.connect('new-token');
    expect(service.getStatus()).toMatchObject({ connected: true, chatIdRegistered: false, linkCode: expect.any(String) });
    await linkAs(service, 7);
  });

  it('rejects connect and does not persist token when telegram polling fails immediately', async () => {
    grammyMock.start.mockImplementationOnce(
      () => Promise.reject(new Error('Conflict: terminated by other getUpdates request')),
    );

    const service = new TelegramRelayService(settings as never);

    await expect(service.connect('bad-token')).rejects.toThrow(
      'Conflict: terminated by other getUpdates request',
    );
    await Promise.resolve();

    expect(settings.set).not.toHaveBeenCalledWith('relay.telegram.bot_token', 'bad-token');
    expect(service.getStatus()).toStrictEqual({
      connected: false,
      botUsername: undefined,
      chatIdRegistered: false,
    });
  });

  it('restores the previous bot when replacing a connected bot fails immediately', async () => {
    const service = new TelegramRelayService(settings as never);

    await service.connect('good-token');
    grammyMock.start.mockImplementationOnce(
      () => Promise.reject(new Error('Conflict: terminated by other getUpdates request')),
    );

    await expect(service.connect('bad-token')).rejects.toThrow(
      'Conflict: terminated by other getUpdates request',
    );
    await Promise.resolve();

    expect(service.getStatus()).toStrictEqual({
      connected: true,
      botUsername: 'kalio_test_bot',
      chatIdRegistered: false,
      linkCode: expect.any(String),
    });
  });

  it('executes registered telegram command callbacks', async () => {
    const service = new TelegramRelayService(settings as never);
    const reply = vi.fn(async () => undefined);
    const commandHandlers = {
      getStatus: vi.fn(async () => 'All systems nominal'),
      stopAll: vi.fn(async () => undefined),
      approveToolConfirmation: vi.fn(async () => 'Approved HITL request req-1.'),
      cancelToolConfirmation: vi.fn(async () => 'Cancelled HITL request req-2.'),
    };

    await service.connect('test-token');
    service.setCommandHandlers(commandHandlers);

    const commandCalls = grammyMock.command.mock.calls as unknown as Array<[string, unknown]>;
    const startHandler = commandCalls.find((call) => call[0] === 'start')?.[1] as
      | ((ctx: CommandContext) => Promise<void>)
      | undefined;
    const registerHandler = commandCalls.find((call) => call[0] === 'register')?.[1] as
      | ((ctx: CommandContext & { match?: string }) => Promise<void>)
      | undefined;
    const helpHandler = commandCalls.find((call) => call[0] === 'help')?.[1] as
      | ((ctx: CommandContext) => Promise<void>)
      | undefined;
    const statusHandler = commandCalls.find((call) => call[0] === 'status')?.[1] as
      | ((ctx: CommandContext) => Promise<void>)
      | undefined;
    const stopHandler = commandCalls.find((call) => call[0] === 'stop')?.[1] as
      | ((ctx: CommandContext) => Promise<void>)
      | undefined;
    const approveHandler = commandCalls.find((call) => call[0] === 'approve')?.[1] as
      | ((ctx: CommandContext & { match?: string }) => Promise<void>)
      | undefined;
    const cancelHandler = commandCalls.find((call) => call[0] === 'cancel')?.[1] as
      | ((ctx: CommandContext & { match?: string }) => Promise<void>)
      | undefined;

    await registerHandler!({ chat: chat(42), reply, match: service.getStatus().linkCode });
    await startHandler!({ chat: chat(42), reply });
    await helpHandler!({ chat: chat(42), reply });
    await statusHandler!({ chat: chat(42), reply });
    await stopHandler!({ chat: chat(42), reply });
    await approveHandler!({ chat: chat(42), reply, match: 'req-1 safe' });
    await cancelHandler!({ chat: chat(42), reply, match: 'req-2 unsafe' });

    expect(settings.set).toHaveBeenCalledWith('relay.telegram.linked_chat_id', '42');
    expect(commandHandlers.getStatus).toHaveBeenCalledOnce();
    expect(commandHandlers.stopAll).toHaveBeenCalledOnce();
    expect(commandHandlers.approveToolConfirmation).toHaveBeenCalledWith('req-1', 'safe');
    expect(commandHandlers.cancelToolConfirmation).toHaveBeenCalledWith('req-2', 'unsafe');
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Linked.'));
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('Kalio is connected.'));
    expect(reply).toHaveBeenCalledWith(expect.stringContaining('/status'));
    expect(reply).toHaveBeenCalledWith('All systems nominal', { parse_mode: 'MarkdownV2' });
    expect(reply).toHaveBeenCalledWith('All sessions stopped.');
    expect(reply).toHaveBeenCalledWith('Approved HITL request req\\-1\\.', { parse_mode: 'MarkdownV2' });
    expect(reply).toHaveBeenCalledWith('Cancelled HITL request req\\-2\\.', { parse_mode: 'MarkdownV2' });
  });

  it('routes registered chat text approval replies through command handlers', async () => {
    const service = new TelegramRelayService(settings as never);
    const reply = vi.fn(async () => undefined);
    const commandHandlers = {
      getStatus: vi.fn(async () => 'All systems nominal'),
      stopAll: vi.fn(async () => undefined),
      approveToolConfirmation: vi.fn(async () => 'Approved HITL request req-text.'),
      cancelToolConfirmation: vi.fn(async () => 'Cancelled HITL request req-text.'),
      handleApprovalReply: vi.fn(async (text: string) => text.startsWith('approve')
        ? 'Approved HITL request req-text.'
        : null),
    };

    await service.connect('test-token');
    service.setCommandHandlers(commandHandlers);

    const onCalls = grammyMock.on.mock.calls as unknown as Array<[string, unknown]>;
    const messageHandler = onCalls.find((call) => call[0] === 'message:text')?.[1] as
      | ((ctx: TextContext & { message?: { text?: string } }) => Promise<void>)
      | undefined;

    await linkAs(service, 42);
    await messageHandler!({ chat: chat(42), reply, message: { text: 'approve req-text safe' } });
    await messageHandler!({ chat: chat(42), reply, message: { text: 'hello' } });

    expect(commandHandlers.handleApprovalReply).toHaveBeenCalledWith('approve req-text safe');
    expect(reply).toHaveBeenCalledWith('Approved HITL request req\\-text\\.', { parse_mode: 'MarkdownV2' });
    expect(reply).toHaveBeenCalledWith(
      'Kalio is connected\\. Use /status, /stop or /help\\.',
      { parse_mode: 'MarkdownV2' },
    );
  });

  it('parses /approve command arguments from message text when grammy match is unavailable', async () => {
    const service = new TelegramRelayService(settings as never);
    const reply = vi.fn(async () => undefined);
    const commandHandlers = {
      getStatus: vi.fn(async () => 'All systems nominal'),
      stopAll: vi.fn(async () => undefined),
      approveToolConfirmation: vi.fn(async () => 'Approved HITL request req-42.'),
      cancelToolConfirmation: vi.fn(async () => 'Cancelled HITL request req-42.'),
    };

    await service.connect('test-token');
    service.setCommandHandlers(commandHandlers);

    const onCalls = grammyMock.on.mock.calls as unknown as Array<[string, unknown]>;
    const messageHandler = onCalls.find((call) => call[0] === 'message:text')?.[1] as
      | ((ctx: TextContext & { message?: { text?: string } }) => Promise<void>)
      | undefined;
    const commandCalls = grammyMock.command.mock.calls as unknown as Array<[string, unknown]>;
    const approveHandler = commandCalls.find((call) => call[0] === 'approve')?.[1] as
      | ((ctx: CommandContext & { match?: string; message?: { text?: string } }) => Promise<void>)
      | undefined;

    await linkAs(service, 42);
    await approveHandler!({
      chat: chat(42),
      reply,
      message: { text: '/approve@kalio_test_bot req-42 looks good' },
    });

    expect(commandHandlers.approveToolConfirmation).toHaveBeenCalledWith('req-42', 'looks good');
    expect(reply).toHaveBeenCalledWith('Approved HITL request req\\-42\\.', { parse_mode: 'MarkdownV2' });
  });

  it('replies with an error when a text approval handler throws', async () => {
    const service = new TelegramRelayService(settings as never);
    const reply = vi.fn(async () => undefined);
    const commandHandlers = {
      getStatus: vi.fn(async () => 'All systems nominal'),
      stopAll: vi.fn(async () => undefined),
      approveToolConfirmation: vi.fn(async () => 'Approved HITL request req-text.'),
      cancelToolConfirmation: vi.fn(async () => 'Cancelled HITL request req-text.'),
      handleApprovalReply: vi.fn(async () => {
        throw new Error('approval parser exploded');
      }),
    };

    await service.connect('test-token');
    service.setCommandHandlers(commandHandlers);

    const onCalls = grammyMock.on.mock.calls as unknown as Array<[string, unknown]>;
    const messageHandler = onCalls.find((call) => call[0] === 'message:text')?.[1] as
      | ((ctx: TextContext & { message?: { text?: string } }) => Promise<void>)
      | undefined;

    await linkAs(service, 42);
    await expect(messageHandler!({ chat: chat(42), reply, message: { text: 'approve req-text safe' } })).resolves.toBeUndefined();

    expect(reply).toHaveBeenCalledWith('Error handling approval reply\\.', { parse_mode: 'MarkdownV2' });
  });

  it('rejects approval commands from chats that are not registered', async () => {
    const service = new TelegramRelayService(settings as never);
    const reply = vi.fn(async () => undefined);
    const commandHandlers = {
      getStatus: vi.fn(async () => 'All systems nominal'),
      stopAll: vi.fn(async () => undefined),
      approveToolConfirmation: vi.fn(async () => 'Approved HITL request req-1.'),
      cancelToolConfirmation: vi.fn(async () => 'Cancelled HITL request req-1.'),
    };

    await service.connect('test-token');
    service.setCommandHandlers(commandHandlers);
    await linkAs(service, 42);

    const commandCalls = grammyMock.command.mock.calls as unknown as Array<[string, unknown]>;
    const approveHandler = commandCalls.find((call) => call[0] === 'approve')?.[1] as
      | ((ctx: CommandContext & { match?: string }) => Promise<void>)
      | undefined;

    await approveHandler!({ chat: chat(77), reply, match: 'req-1 because' });

    expect(commandHandlers.approveToolConfirmation).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  });
});
