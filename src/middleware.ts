import cache from './cache';
import SignalAddon from './addons/signal';
import SlackAddon from './addons/slack';
import DiscordAddon from './addons/discord';
import { Context, Messenger } from './interfaces';
import TelegramAddon from './addons/telegram';

/**
 * What the "Reply Private" button carries. Telegram allows 64 bytes, so only ids fit; names
 * and categories are looked up when the button is pressed.
 */
const privateButton = (userId: string | number, ticketId: string | number): string =>
  `private:${userId}:${ticketId}`;

/**
 * Builds an inline keyboard with a "Reply Private" button.
 *
 * @param userId - The user's ID.
 * @param ticketId - The ticket identifier.
 * @returns The reply markup object.
 */
const buildInlineKeyboard = (
  userId: string | number,
  ticketId: string | number,
): object => ({
  html: '',
  inline_keyboard: [
    [
      {
        text: cache.config.language.replyPrivate,
        callback_data: privateButton(userId, ticketId),
      },
    ],
  ],
});

/**
 * Escapes special characters for MarkdownV2, HTML, or Markdown formats.
 *
 * @param str - The string to escape.
 * @returns The escaped string.
 */
const strictEscape = (str: string): string => {
  const { parse_mode: parseMode } = cache.config;
  switch (parseMode) {
    case 'MarkdownV2':
      // Escape all special MarkdownV2 characters
      return str.replace(/([[\]()_*~`>#+\-=\|{}.!\\])/g, '\\$1');
    case 'HTML':
      return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;'); // Escape single quotes
    case 'Markdown':
      // Escape special Markdown characters (square brackets separately for safety)
      return str
        .replace(/([[\]_*`])/g, '\$1')
        .replace(/(\[|\])/g, '\$1');
    default:
      return str.toString();
  }
};

/** Whether an id belongs to a visitor of the web chat, who is reached through their connection. */
const isWebVisitor = (id: string | number, messenger: string): boolean =>
  messenger === Messenger.WEB || (messenger === Messenger.TELEGRAM && String(id).startsWith('WEB'));

/**
 * Sends a message through the appropriate messenger addon.
 *
 * @param id - The target identifier.
 * @param messenger - The messenger type.
 * @param msg - The message text.
 * @param extra - Extra options (default includes the configured parse mode).
 * @returns The id of the message, or null when it could not be sent. Telegram throws instead.
 */
async function sendMessage (
  id: string | number,
  messenger: string,
  msg: string,
  extra: any = { parse_mode: cache.config.parse_mode }
): Promise<string | null> {
  // Tickets of web chat visitors are stored as Telegram tickets
  const messengerType = isWebVisitor(id, messenger) ? Messenger.WEB : messenger as Messenger;
  // Remove extra spaces
  const cleanedMsg = msg.replace(/ {2,}/g, ' ');
  
  switch (messengerType) {  
    case Messenger.TELEGRAM:
      return await TelegramAddon.getInstance().sendMessage(id, cleanedMsg, extra);
    case Messenger.SIGNAL:
      return await SignalAddon.getInstance().sendMessage(id, cleanedMsg, extra);
    case Messenger.SLACK:
      return await SlackAddon.getInstance().sendMessage(id, cleanedMsg, extra);
    case Messenger.DISCORD:
      return await DiscordAddon.getInstance().sendMessage(id, cleanedMsg, extra);
    case Messenger.WEB: {
      const socketId = id.toString().split('WEB')[1];
      cache.io.to(socketId).emit('chat_staff', cleanedMsg);
      // Every connection has a room of its own, which is gone once the visitor has left
      const rooms = cache.io.sockets?.adapter.rooms;
      return !rooms || rooms.has(socketId) ? socketId : null;
    }
    default:
      throw new Error('Invalid messenger type');
  }
};

/**
 * Replies to a message within the given context.
 *
 * @param ctx - The message context.
 * @param msgText - The reply text.
 * @param extra - Extra options (default includes the configured parse mode).
 */
const reply = async (
  ctx: Context,
  msgText: string,
  extra: any = { parse_mode: cache.config.parse_mode }
): Promise<void> => {
  const chatId = ctx.message?.chat?.id ?? ctx.chat?.id;
  if (!chatId) return;
  await sendMessage(chatId, ctx.messenger, msgText, extra);
};

export { buildInlineKeyboard, privateButton, isWebVisitor, strictEscape, sendMessage, reply };
