import type { Logger } from '@nestjs/common';
import type { Bot } from 'grammy';
import type { RelayCommandHandlers } from '../relay-command-handlers.interface';
import { escapeMarkdownV2 } from './telegram.utils';

type TelegramTextContext = {
  chat: { id: number; type: string };
  match?: string | RegExpMatchArray;
  message?: { text?: string };
  reply: (text: string, extra?: { parse_mode: 'MarkdownV2' }) => Promise<unknown>;
};

interface TelegramCommandRegistrationOptions {
  getChatId: () => string | null;
  /** Links the chat when the one-time code from Settings is right. */
  linkChat: (chatId: string, code: string) => Promise<boolean>;
  getCommandHandlers: () => RelayCommandHandlers | null;
  logger: Pick<Logger, 'error'>;
}

const HOW_TO_LINK = 'This bot is not linked yet. Open Kalio, go to Settings, Telegram, and follow the link shown there, or send /register with the code.';
const REPLY_INTERVAL_MS = 3_000;

/**
 * Only the linked chat may use the bot; anybody can find a bot in Telegram. Strangers get no answer once a chat is
 * linked, and only the linking steps before that. Groups cannot be linked: every member would get the owner's rights.
 */
export function registerTelegramCommands(bot: Bot, options: TelegramCommandRegistrationOptions): void {
  let lastUnlinkedReplyAt = 0;

  const ownerOnly = <T extends TelegramTextContext>(handler: (ctx: T) => Promise<void>) => async (ctx: T): Promise<void> => {
    const chatId = options.getChatId();
    if (chatId) {
      if (chatId === String(ctx.chat.id)) await handler(ctx);
      return;
    }
    if (ctx.chat.type !== 'private' || Date.now() - lastUnlinkedReplyAt < REPLY_INTERVAL_MS) return;
    lastUnlinkedReplyAt = Date.now();
    await ctx.reply(HOW_TO_LINK);
  };

  const link = async (ctx: TelegramTextContext): Promise<void> => {
    const code = commandArgument(ctx);
    if (options.getChatId() || !code || ctx.chat.type !== 'private') return connected(ctx);
    try {
      if (await options.linkChat(String(ctx.chat.id), code)) {
        await ctx.reply('Linked. Kalio notifications will be sent to this chat.');
      } else if (Date.now() - lastUnlinkedReplyAt >= REPLY_INTERVAL_MS) {
        lastUnlinkedReplyAt = Date.now();
        await ctx.reply('This code is not valid. Take the current one from Settings, Telegram in Kalio.');
      }
    } catch (err) {
      options.logger.error('Failed to register Telegram chat', err instanceof Error ? err : new Error(String(err)));
      await ctx.reply('Failed to link this chat. Take the new code from Settings, Telegram in Kalio and try again.');
    }
  };
  const connected = ownerOnly(async (ctx: TelegramTextContext) => {
    await ctx.reply('Kalio is connected. Use /help to see available commands.');
  });

  bot.command('start', link);
  bot.command('register', link);

  bot.command('help', ownerOnly(async (ctx) => {
    await ctx.reply(
      '/status - Show active sessions\n' +
      '/stop - Stop all running sessions\n' +
      '/approve <requestId> [reason] - Approve a HITL request\n' +
      '/cancel <requestId> [reason] - Cancel a HITL request\n' +
      '/help - Show this message',
    );
  }));

  bot.command('status', ownerOnly(async (ctx) => {
    const commandHandlers = options.getCommandHandlers();
    if (!commandHandlers) {
      await ctx.reply('Status not available yet.');
      return;
    }
    try {
      const status = await commandHandlers.getStatus();
      await ctx.reply(escapeMarkdownV2(status), { parse_mode: 'MarkdownV2' });
    } catch (err) {
      options.logger.error('Error handling /status command', err instanceof Error ? err : new Error(String(err)));
      await ctx.reply('Error retrieving status.');
    }
  }));

  bot.command('stop', ownerOnly(async (ctx) => {
    const commandHandlers = options.getCommandHandlers();
    if (!commandHandlers) {
      await ctx.reply('Stop not available yet.');
      return;
    }
    try {
      await commandHandlers.stopAll();
      await ctx.reply('All sessions stopped.');
    } catch (err) {
      options.logger.error('Error handling /stop command', err instanceof Error ? err : new Error(String(err)));
      await ctx.reply('Error stopping sessions.');
    }
  }));

  bot.command('approve', ownerOnly((ctx) => handleApprovalCommand(ctx, 'approve', options)));
  bot.command('cancel', ownerOnly((ctx) => handleApprovalCommand(ctx, 'cancel', options)));

  bot.on('message:text', ownerOnly(async (ctx: TelegramTextContext) => {
    const text = textFromContext(ctx);
    const commandHandlers = options.getCommandHandlers();
    if (text && commandHandlers?.handleApprovalReply) {
      try {
        const response = await commandHandlers.handleApprovalReply(text);
        if (response) {
          await ctx.reply(escapeMarkdownV2(response), { parse_mode: 'MarkdownV2' });
          return;
        }
      } catch (err) {
        options.logger.error(
          'Error handling Telegram approval reply',
          err instanceof Error ? err : new Error(String(err)),
        );
        await ctx.reply('Error handling approval reply\\.', { parse_mode: 'MarkdownV2' });
        return;
      }
    }
    await ctx.reply('Kalio is connected\\. Use /status, /stop or /help\\.', { parse_mode: 'MarkdownV2' });
  }));
}

async function handleApprovalCommand(
  ctx: TelegramTextContext,
  decision: 'approve' | 'cancel',
  options: TelegramCommandRegistrationOptions,
): Promise<void> {
  const commandHandlers = options.getCommandHandlers();
  if (!commandHandlers) {
    await ctx.reply('Approval commands are not available yet\\.', { parse_mode: 'MarkdownV2' });
    return;
  }

  const parsed = parseCommandArgs(commandArgument(ctx));
  if (!parsed.requestId) {
    await ctx.reply(`Usage: /${decision} <requestId> [reason]`);
    return;
  }

  try {
    const response = decision === 'approve'
      ? await commandHandlers.approveToolConfirmation(parsed.requestId, parsed.reason)
      : await commandHandlers.cancelToolConfirmation(parsed.requestId, parsed.reason);
    await ctx.reply(escapeMarkdownV2(response), { parse_mode: 'MarkdownV2' });
  } catch (err) {
    options.logger.error(`Error handling /${decision} command`, err instanceof Error ? err : new Error(String(err)));
    await ctx.reply(`Error handling /${decision}\\.`, { parse_mode: 'MarkdownV2' });
  }
}

function commandArgument(ctx: TelegramTextContext): string {
  const matchText = typeof ctx.match === 'string' ? ctx.match : ctx.match?.[0];
  return (matchText ?? textFromContext(ctx)?.replace(/^\/\w+(?:@\S+)?\s*/, '') ?? '').trim();
}

function parseCommandArgs(input: string): { requestId: string | null; reason?: string } {
  const trimmed = input.trim();
  if (!trimmed) {
    return { requestId: null };
  }
  const [requestId, ...reasonParts] = trimmed.split(/\s+/);
  const reason = reasonParts.join(' ').trim();
  return {
    requestId,
    ...(reason ? { reason } : {}),
  };
}

function textFromContext(ctx: { message?: { text?: string } }): string | null {
  return ctx.message?.text ?? null;
}
