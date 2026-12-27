import * as db from './db';
import cache from './cache';
import { buildInlineKeyboard, privateButton, reply, sendMessage, strictEscape } from './middleware';
import * as staff from './staff';
import * as team from './team';
import { Addon, Context, Messenger, ModeData } from './interfaces';
import * as log from './logger'
import { userRefCodeLine } from './refcode';
import { oneAtATime } from './queue';
import { recordFile } from './usermessage';
import { countMessage, resetSpamLimit } from './spam';
import { collectAlbum } from './album';
import { MAX_TEXT, splitText } from './longtext';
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
  const { from, session } = ctx;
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
            callback_data: privateButton(from.id, modeData.ticketid),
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

// Limit of Telegram
const MAX_CAPTION = 1024;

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

/** Tells staff whether their file reached the user. */
function confirmToStaff(ctx: Context, sent: string | null, name: string | null): void {
  const { language, autoreply_confirmation: confirm } = cache.config;
  if (!sent) {
    reply(ctx, language.file_not_sent).catch(log.error);
  } else if (confirm) {
    reply(ctx, `${language.file_sent} ${strictEscape(name ?? '')}`.trim()).catch(log.error);
  }
}

/** A file staff sent, with the update it came in. */
interface StaffFile {
  file: OutgoingFile;
  ctx: Context;
}

// Albums that belong to an internal note, in case a file arrives after the others
const noteAlbums = new Set<string>();

/**
 * Hands over a file staff sent, an album as a whole: only one of its files has the caption
 * that may make it an internal note, and that is not always the first one.
 */
async function withAlbum(staffFile: StaffFile, deliver: (files: StaffFile[]) => Promise<void>): Promise<void> {
  const { message, chat } = staffFile.ctx;
  if (!message.media_group_id) {
    await deliver([staffFile]);
    return;
  }
  const album = `${chat.id}:${message.media_group_id}`;
  if (noteAlbums.has(album)) return;
  collectAlbum(album, staffFile, async (files) => {
    if (noteOf(files) !== null) {
      noteAlbums.add(album);
      setTimeout(() => noteAlbums.delete(album), 60_000).unref();
    }
    await deliver(files);
  });
}

/** The internal note in the captions of the files, or null when they are for the user. */
function noteOf(files: StaffFile[]): string | null {
  const notes = files.map(({ ctx }) => staff.internalNote(ctx.message.caption || '')).filter((note) => note !== null);
  return notes.length > 0 ? [...new Set(notes)].filter(Boolean).join('\n') : null;
}

/** Sends files one after the other, so that they keep their order, and tells staff the result. */
async function sendStaffFiles(
  files: StaffFile[],
  userId: string | number,
  messenger: string,
  name: string | null,
  replyMarkup?: object,
): Promise<boolean> {
  let sent: string | null = null;
  for (const { file, ctx } of files) {
    sent = await sendFile(file, userId, messenger, { text: ctx.message.caption || '' }, replyMarkup);
    if (!sent) break;
  }
  confirmToStaff(files[0].ctx, sent, name);
  return Boolean(sent);
}

/**
 * Sends files from staff to the customer of the open private chat. Like a text there, they
 * open no ticket for the staff member and do not reveal their name (anonymous_replies).
 */
async function sendPrivateFiles(files: StaffFile[], { userid, name, ticketid }: ModeData, buttons: object): Promise<void> {
  const [{ ctx }] = files;
  const note = noteOf(files);
  if (note !== null) {
    await team.addInternalNoteCommand(ctx, Number(ticketid), note);
    return;
  }
  if (await sendStaffFiles(files, userid, ctx.messenger, name, buttons)) await db.touch(Number(ticketid));
}

/**
 * Sends files staff posted as the answer to a ticket to its user. Like a text, a file that
 * answers nothing stays in the group.
 */
async function answerWithFiles(files: StaffFile[]): Promise<void> {
  // Any file of an album may carry the reply
  const { ctx } = files.find((staffFile) => staffFile.ctx.message.reply_to_message) ?? files[0];
  const ticket = await staff.findRepliedTicket(ctx);
  if (ticket === undefined) return;
  if (!ticket) {
    reply(ctx, cache.config.language.ticketClosedError).catch(log.error);
    return;
  }

  const note = noteOf(files);
  if (note !== null) {
    await team.addInternalNoteCommand(ctx, ticket.ticketId, note);
    return;
  }
  if (await sendStaffFiles(files, ticket.userid, ticket.messenger, staff.customerName(ctx, ticket))) {
    resetSpamLimit(ticket.userid);
    await db.touch(ticket.ticketId);
  }
}

/** What staff see with a file of a user: the ticket header and the text the user wrote. */
function userCaption(ctx: Context, ticketId: string | number): Caption {
  const { language } = cache.config;
  const { from, caption } = ctx.message;
  return {
    header: `${language.ticket} #T${String(ticketId).padStart(6, '0')} ${language.from} ${from.first_name} ${language.language}: ${from.language_code}`,
    text: caption || '',
  };
}

/** Tells a user whether their file reached staff. */
function confirmToUser(ctx: Context, delivered: boolean, ticketId: string | number): void {
  const { config } = cache;
  if (!delivered) {
    reply(ctx, config.language.notDelivered, {}).catch(log.error);
    return;
  }

  // Send confirmation message if enabled
  if (!config.autoreply_confirmation) return;
  const confirmationMessage = `${config.language.confirmationMessage}${config.show_user_ticket
    ? `${config.language.yourTicketId} #T${String(ticketId).padStart(6, '0')}`
    : ''
    }${userRefCodeLine(Number(ticketId), ctx.messenger)}`;
  sendMessage(ctx.chat.id, ctx.messenger, confirmationMessage).catch(log.error);
}

/**
 * Sends a file of a customer to the staff member of the open private chat. Like a text
 * there, it is not limited and opens no new ticket, also when the ticket is closed.
 */
async function sendCustomerFile(file: OutgoingFile, ctx: Context): Promise<void> {
  const { userid, ticketid } = ctx.session.modeData;
  const sent = await sendFile(file, userid, ctx.messenger, userCaption(ctx, ticketid), replyMarkup(ctx));
  if (sent) await db.touch(Number(ticketid));
  confirmToUser(ctx, Boolean(sent), ticketid);
}

/** Sends a file of a user to the staff chat and the group of the category they picked. */
async function forwardUserFile(file: OutgoingFile, ctx: Context): Promise<void> {
  const { message, session } = ctx;
  const { config } = cache;
  if (!await forwardFile(ctx)) return;

  const ticket = await db.getTicketByUserId(message.from.id.toString(), session.groupCategory);
  if (!ticket) {
    reply(ctx, config.language.textFirst).catch(log.error);
    return;
  }

  const { ticketId } = ticket;
  const caption = userCaption(ctx, ticketId);
  // Not awaited: a slow webhook must not hold the file back
  recordFile(ticket, ctx, file.type).catch(log.error);
  const group = categoryGroup(ctx);
  // Same buttons as for texts
  const buttons = config.allow_private
    ? buildInlineKeyboard(ctx.from.id, ticketId)
    : {};
  const [messageId, groupMessageId] = await Promise.all([
    sendFile(file, config.staffchat_id, config.staffchat_type, caption),
    group ? sendFile(file, group, ticket.messenger, caption, buttons) : null,
  ]);
  if (messageId) {
    db.addIdAndName(ticketId, messageId, message.from.first_name);
  }
  confirmToUser(ctx, Boolean(messageId || groupMessageId), ticketId);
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
    await withAlbum({ file, ctx }, answerWithFiles);
  } else if (staff.isStaffInPrivateChat(ctx)) {
    // Taken now: the private chat may be ended while the rest of an album arrives
    const customer = { ...ctx.session.modeData };
    const buttons = replyMarkup(ctx);
    await withAlbum({ file, ctx }, (files) => sendPrivateFiles(files, customer, buttons));
  } else if (ctx.session.mode === 'private_reply') {
    await sendCustomerFile(file, ctx);
  } else {
    await forwardUserFile(file, ctx);
  }
};

/**
 * Decides whether a file may be forwarded and makes sure its sender has a ticket.
 *
 * @param ctx - The bot context.
 * @returns false when its sender is over the spam limit or banned.
 */
async function forwardFile(ctx: Context): Promise<boolean> {
  const { session, message, messenger } = ctx;
  const verdict = countMessage(ctx);
  if (verdict === 'limit') {
    sendMessage(ctx.chat.id, messenger, cache.config.language.blockedSpam, {}).catch(log.error);
  }
  if (verdict === 'limit' || verdict === 'blocked') return false;

  const userId = message.from.id.toString();
  const banned = await oneAtATime(userId, async () => {
    const ticket = await db.getTicketByUserId(userId, session.groupCategory);
    if (!ticket || !ticket.status || ticket.status === 'closed') {
      await db.add(userId, 'open', session.groupCategory, messenger);
    }
    return ticket?.status === 'banned';
  });
  return !banned;
};

export { fileHandler, forwardFile };
