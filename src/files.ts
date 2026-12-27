import * as db from './db';
import cache from './cache';
import { buildInlineKeyboard, reply, sendMessage, strictEscape } from './middleware';
import * as staff from './staff';
import * as team from './team';
import { Addon, Context, Messenger } from './interfaces';
import * as log from './logger'
import { userRefCodeLine } from './refcode';
import { oneAtATime } from './queue';
import { countMessage } from './spam';
import { categoryGroup } from './categorygroup';

/**
 * Generates the reply markup for a private reply.
 *
 * @param ctx - The current bot context.
 * @returns The reply markup object.
 */
const replyMarkup = (ctx: Context): { html: string; inline_keyboard: Array<Array<{ text: string; url?: string; callback_data?: string }>> } => {
  const { config } = cache;
  const { language, direct_reply: directReply } = config;
  const { from, message, session } = ctx;
  const { modeData } = session;
  return {
    html: '',
    inline_keyboard: [
      [
        directReply
          ? {
            text: language.replyPrivate,
            url: `https://t.me/${from.username}`,
          }
          : {
            text: language.replyPrivate,
            callback_data: `${from.id}---${message.from.first_name}---${modeData.category}---${modeData.ticketid}`,
          },
      ],
    ],
  };
};

const SEND_METHODS = {
  document: 'sendDocument',
  photo: 'sendPhoto',
  video: 'sendVideo',
  voice: 'sendVoice',
  audio: 'sendAudio',
  sticker: 'sendSticker',
  video_note: 'sendVideoNote',
} as const;
type FileType = keyof typeof SEND_METHODS;

/** The file to send on, and how. */
interface OutgoingFile {
  type: FileType;
  bot: Addon;
  /** The messenger the file came from. */
  messenger: string;
  fileId: string;
}

/**
 * What goes with a file: the text its sender wrote and, for staff, the ticket header.
 */
interface Caption {
  header?: string;
  text: string;
}

// Limits of Telegram
const MAX_CAPTION = 1024;
const MAX_TEXT = 4096;

/** Splits a text into parts of at most `size` characters, between words where possible. */
function splitText(text: string, size: number): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const space = Math.max(rest.lastIndexOf(' ', size), rest.lastIndexOf('\n', size));
    let end = space > 0 ? space : size;
    // Do not cut an emoji in half
    if (/[\uD800-\uDBFF]/.test(rest[end - 1])) end--;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end);
  }
  return [...parts, rest];
}

/**
 * Sends a file with its caption to a chat.
 *
 * @returns The id of the sent file, or null when it or its caption could not be sent.
 */
async function sendFile(
  { type, bot, messenger: origin, fileId }: OutgoingFile,
  chatId: string | number,
  messenger: string,
  { header = '', text }: Caption,
  replyMarkup: object = {},
): Promise<string | null> {
  const send = bot[SEND_METHODS[type]];
  if (!send) return null;
  // A file id means nothing to another messenger, and neither does the chat id to this one
  if (messenger !== origin) {
    log.error(`Files cannot be sent from ${origin} to ${messenger}`);
    return null;
  }
  const caption = header ? `${header}\n\n\n${text}` : text;
  // Stickers and round videos cannot carry a caption: send the file, then the caption as text (#107)
  if (type === 'sticker' || type === 'video_note') {
    const messageId = (await send.call(bot, chatId, fileId)) as string | null;
    if (messageId && caption.trim()) sendMessage(chatId, messenger, caption).catch(log.error);
    return messageId ?? null;
  }

  const tooLong = messenger === Messenger.TELEGRAM && caption.length > MAX_CAPTION;
  const options = { caption: tooLong ? header : caption, reply_markup: replyMarkup };
  const messageId = ((await send.call(bot, chatId, fileId, options)) as string | null) ?? null;
  if (!messageId || !tooLong) return messageId;

  // The user's text follows in messages of its own, each with the header so staff can reply to it
  const start = header ? `${header}\n\n` : '';
  try {
    for (const part of splitText(text, MAX_TEXT - start.length)) {
      await sendMessage(chatId, messenger, start + part, {});
    }
    return messageId;
  } catch (err) {
    log.error('Could not send a long caption:', err);
    return null;
  }
}

/**
 * The id of a received file. Telegram's is part of the message; asking Telegram for the
 * file (getFile) fails above 20 MB, while sending it on by its id has no such limit.
 */
async function receivedFileId(type: FileType, ctx: Context): Promise<string> {
  const media = (ctx.message as unknown as Record<string, unknown>)[type];
  // A photo comes in several sizes, the largest one last
  const file = (Array.isArray(media) ? media[media.length - 1] : media) as { file_id: string } | undefined;
  return file?.file_id ?? ((await ctx.getFile()) as { file_id: string }).file_id;
}

/**
 * Whether the sender is the staff side of an open private chat. The buttons carry the
 * ticket id along in both directions, so the customer is the one who owns the ticket.
 */
async function isStaffInPrivateChat(ctx: Context): Promise<boolean> {
  const { mode, modeData } = ctx.session;
  if (mode !== 'private_reply' || !modeData?.userid) return false;
  const ticket = await db.findTicket(Number(modeData.ticketid));
  return String(ticket?.userid) !== String(ctx.message.from.id);
}

/**
 * Sends a file from staff to the customer of the open private chat. Like a text there, it
 * opens no ticket for the staff member and does not reveal their name (anonymous_replies).
 */
async function sendPrivateFile(file: OutgoingFile, ctx: Context): Promise<void> {
  const { userid, name } = ctx.session.modeData;
  const sent = await sendFile(file, userid, ctx.messenger, { text: ctx.message.caption || '' }, replyMarkup(ctx));
  confirmToStaff(ctx, sent, name);
}

/** Tells staff whether their file reached the user. */
function confirmToStaff(ctx: Context, sent: string | null, name: string | null): void {
  const { language, autoreply_confirmation: confirm } = cache.config;
  if (!sent) {
    reply(ctx, language.file_not_sent).catch(log.error);
  } else if (confirm) {
    reply(ctx, `${language.file_sent} ${strictEscape(name ?? '')}`.trim()).catch(log.error);
  }
}

// Albums that belong to an internal note
const noteAlbums = new Set<string>();

/**
 * Sends a file staff posted as the answer to a ticket to its user. Like a text, a file
 * that answers nothing stays in the group.
 */
async function answerWithFile(file: OutgoingFile, ctx: Context): Promise<void> {
  const caption = ctx.message.caption || '';
  const note = staff.internalNote(caption);
  const album = ctx.message.media_group_id;
  // Only the first file of an album has the caption; the others must stay internal as well
  if (note !== null && album) {
    noteAlbums.add(album);
    setTimeout(() => noteAlbums.delete(album), 60_000).unref();
  }

  const ticket = await staff.findRepliedTicket(ctx);
  if (ticket === undefined) return;
  if (!ticket) {
    reply(ctx, cache.config.language.ticketClosedError).catch(log.error);
    return;
  }

  if (note !== null) {
    await team.addInternalNoteCommand(ctx, ticket.ticketId, note);
    return;
  }
  if (album && noteAlbums.has(album)) return;

  const sent = await sendFile(file, ticket.userid, ticket.messenger, { text: caption });
  confirmToStaff(ctx, sent, staff.customerName(ctx, ticket));
}

/**
 * Sends a file of a user to the staff chat and the group of the category they picked, or
 * to the other side of an open private chat.
 */
async function forwardUserFile(file: OutgoingFile, ctx: Context): Promise<void> {
  const { message, session } = ctx;
  const { config } = cache;
  const userInfo = await forwardFile(ctx);
  if (userInfo === null) return;

  const ticket = await db.getTicketByUserId(message.from.id.toString(), session.groupCategory);
  if (!ticket) {
    reply(ctx, config.language.textFirst).catch(log.error);
    return;
  }

  const { ticketId } = ticket;
  const paddedId = ticketId.toString().padStart(6, '0');
  const caption = {
    header: `${config.language.ticket} #T${paddedId} ${userInfo.trimEnd()}`,
    text: message.caption || '',
  };

  let delivered: boolean;
  // A new Telegram session has an empty userid: only an open private chat sets one
  if (session.modeData?.userid) {
    delivered = Boolean(await sendFile(file, session.modeData.userid, ctx.messenger, caption, replyMarkup(ctx)));
  } else {
    const group = categoryGroup(ctx);
    // Same buttons as for texts
    const buttons = config.allow_private
      ? buildInlineKeyboard(ctx.from.id, message.from.first_name, session.groupCategory, ticketId)
      : {};
    const [messageId, groupMessageId] = await Promise.all([
      sendFile(file, config.staffchat_id, config.staffchat_type, caption),
      group ? sendFile(file, group, ticket.messenger, caption, buttons) : null,
    ]);
    if (messageId) {
      db.addIdAndName(ticketId, messageId, message.from.first_name);
    }
    delivered = Boolean(messageId || groupMessageId);
  }

  if (!delivered) {
    sendMessage(ctx.chat.id, ctx.messenger, config.language.notDelivered, {}).catch(log.error);
    return;
  }

  // Send confirmation message if enabled
  if (!config.autoreply_confirmation) return;
  const confirmationMessage = `${config.language.confirmationMessage}${config.show_user_ticket
    ? `${config.language.yourTicketId} #T${paddedId}`
    : ''
    }${userRefCodeLine(ticketId, ticket.messenger)}`;
  sendMessage(ctx.chat.id, ticket.messenger, confirmationMessage).catch(log.error);
}

/**
 * Handles a file (document, photo, video, sticker, voice, audio, video_note) from a user
 * or from staff.
 *
 * @param type - The type of file ('document', 'photo', 'video', 'sticker', 'voice', 'audio' or 'video_note').
 * @param bot - The bot addon instance.
 * @param ctx - The bot context.
 */
async function fileHandler(type: string, bot: Addon, ctx: Context) {
  const isGroup = ctx.chat.type !== 'private';
  // Like text: in a group only staff may send files, everyone else is ignored
  if (isGroup && !ctx.session.admin) return;
  if (!bot[SEND_METHODS[type as FileType]]) return;

  const fileId = await receivedFileId(type as FileType, ctx);
  const file: OutgoingFile = { type: type as FileType, bot, messenger: ctx.messenger, fileId };
  if (isGroup) {
    await answerWithFile(file, ctx);
  } else if (await isStaffInPrivateChat(ctx)) {
    await sendPrivateFile(file, ctx);
  } else {
    await forwardUserFile(file, ctx);
  }
};

/**
 * Decides whether a file may be forwarded and makes sure its sender has a ticket.
 *
 * @param ctx - The bot context.
 * @returns The user information for the ticket header, or null when the file must not be
 *   forwarded because its sender is over the spam limit or banned.
 */
async function forwardFile(ctx: Context): Promise<string | null> {
  const { session, message, messenger } = ctx;
  // Like texts: an open private chat is not limited
  if (session.mode !== 'private_reply') {
    const verdict = countMessage(ctx);
    if (verdict === 'limit') {
      sendMessage(ctx.chat.id, messenger, cache.config.language.blockedSpam, {}).catch(log.error);
    }
    if (verdict === 'limit' || verdict === 'blocked') return null;
  }

  const userId = message.from.id.toString();
  const banned = await oneAtATime(userId, async () => {
    const ticket = await db.getTicketByUserId(userId, session.groupCategory);
    if (!ticket || !ticket.status || ticket.status === 'closed') {
      await db.add(userId, 'open', session.groupCategory, messenger);
    }
    return ticket?.status === 'banned';
  });
  if (banned) return null;
  const { language } = cache.config;
  return `${language.from} ${message.from.first_name} ${language.language}: ${message.from.language_code}\n\n`;
};

export { fileHandler, forwardFile };
