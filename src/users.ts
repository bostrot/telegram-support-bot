import { Context, ParseMode } from './interfaces';
import cache from './cache';
import * as llm from './addons/llm';
import * as db from './db';
import { buildInlineKeyboard, strictEscape as esc, reply, sendMessage } from './middleware';
import { ISupportee } from './db';
import { Autoreply } from './interfaces';
import * as log from './logger'
import * as triage from './triage';
import * as workflows from './workflows';
import { userRefCodeLine } from './refcode';
import { countMessage } from './spam';
import { sendLongText } from './longtext';
import { categoryGroup } from './categorygroup';
import { announce, countForStatistics, remember } from './usermessage';

const TIME_BETWEEN_CONFIRMATION_MESSAGES = 86400000; // 24 hours
const TIME_BETWEEN_OFFLINE_NOTICES = 43200000; // 12 hours

// When users were told that support is closed. Not in the session, which some messengers don't keep.
const offlineNotices = new Map<string, number>();

/**
 * Generates a ticket message with triage prefix and priority indicators.
 *
 * @param ticket - Ticket object with a toString() method.
 * @param ctx - Bot context.
 * @param autoReplyInfo - Optional auto-reply info to append.
 * @param text - The part of the message to show, by default all of it.
 * @returns The formatted ticket message.
 */
function formatMessageAsTicket(
  ticket: { toString: () => string },
  ctx: Context,
  autoReplyInfo?: any,
  text: string = ctx.message.text,
): string {
  const { config } = cache;
  const userId = ctx.message.from.id;
  let name = `[${esc(ctx.message.from.first_name,)}](tg://user?id=${userId})`;
  if (config.anonymous_tickets || config.staffchat_parse_mode === ParseMode.PLAINTEXT) {
    name = ctx.message.from.first_name;
  }

  // Priority indicator prefix
  const priorityIcons: Record<string, string> = { urgent: '🔴', high: '🟠', normal: '🟡', low: '⚪' };
  const ticketObj = (ctx.session as any).ticketData;
  let priorityPrefix = '';
  if (ticketObj && ticketObj.priority && ticketObj.priority !== 'normal') {
    priorityPrefix = `${priorityIcons[ticketObj.priority] || ''} `;
  }

  // Assignment info prefix
  let assignPrefix = '';
  if (ticketObj && ticketObj.assigned_to) {
    const assignedMember = cache.staffMembers?.get(ticketObj.assigned_to);
    const assignName = assignedMember?.name || ticketObj.assigned_to;
    assignPrefix = `📋 Assigned: ${assignName}\n`;
  }

  // Tags prefix
  let tagsPrefix = '';
  if (ticketObj && ticketObj.tags && ticketObj.tags.length > 0) {
    tagsPrefix = `🏷️ ${ticketObj.tags.map((t: string) => `#${t}`).join(' ')}\n`;
  }

  return `${priorityPrefix}${config.language.ticket} #T${ticket
    .toString()
    .padStart(6, '0')} ${config.language.from} ${name} ${config.language.language}: ${ctx.message.from.language_code} ${ctx.session.groupTag}\n\n${assignPrefix}${tagsPrefix}${esc(
      text,
    )}\n\n${autoReplyInfo ? `*${autoReplyInfo}*` : ''}`;
}

/**
 * Creates a formatted auto-reply ticket message.
 *
 * @param msg - The auto-reply message content.
 * @param ctx - Bot context.
 * @returns The formatted auto-reply message.
 */
function createAutoReplyMessage(msg: string, ctx: Context): string {
  const { config } = cache;
  const senderName = ctx.message.from.first_name;
  return config.clean_replies
    ? msg
    : `${config.language.dear} ${esc(senderName)},\n\n${msg}\n\n${config.language.regards}\n${config.language.automatedReplyAuthor}\n\n*${config.language.automatedReply}*`;
}

/**
 * Whether `question` appears in `text` as a whole word or phrase: not directly
 * preceded or followed by a letter, digit or underscore (any script). The check
 * is only applied on a side where the question itself starts or ends with such a
 * character, so a question like 'are you sure?' still matches before a space or
 * at the end of the message.
 *
 * @param text - The user's message.
 * @param question - The configured auto-reply question.
 * @param ignoreCase - Whether to compare without regard to letter case.
 * @returns True if the question is found as a whole word.
 */
function containsWholeWord(text: string, question: string, ignoreCase: boolean): boolean {
  const wordChar = /[\p{L}\p{N}\p{M}_]/u;
  const escaped = question.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const before = wordChar.test(question[0] ?? '') ? '(?<![\\p{L}\\p{N}\\p{M}_])' : '';
  const after = wordChar.test(question.slice(-1)) ? '(?![\\p{L}\\p{N}\\p{M}_])' : '';
  return new RegExp(`${before}${escaped}${after}`, ignoreCase ? 'iu' : 'u').test(text);
}

/**
 * Returns the first `autoreply` entry whose question appears in the message, or
 * undefined. Matching is case-sensitive unless `ignoreCase` is set, so with
 * `autoreply_ignore_case: true` the question 'install' also answers "Install?".
 * With `wholeWord` (`autoreply_whole_word: true`) the question must appear as a
 * whole word, so 'install' no longer answers "uninstall" or "reinstalled".
 *
 * An entry can override both settings with its own `ignore_case` / `whole_word`
 * (true or false); any other value falls back to the global setting.
 *
 * @param messageText - The user's message.
 * @param items - Configured auto-reply entries.
 * @param ignoreCase - Whether to compare without regard to letter case.
 * @param wholeWord - Whether the question must appear as a whole word.
 * @returns The matching entry, if any.
 */
function findAutoReply(
  messageText: string,
  items: Autoreply[],
  ignoreCase: boolean,
  wholeWord = false,
): Autoreply | undefined {
  return items.find((item) => {
    if (!item?.question) return false;
    const question = String(item.question);
    const itemIgnoreCase = typeof item.ignore_case === 'boolean' ? item.ignore_case : ignoreCase;
    const itemWholeWord = typeof item.whole_word === 'boolean' ? item.whole_word : wholeWord;
    if (itemWholeWord) return containsWholeWord(messageText, question, itemIgnoreCase);
    if (itemIgnoreCase) return messageText.toLowerCase().includes(question.toLowerCase());
    return messageText.includes(question);
  });
}

/**
 * Checks for common questions and LLM responses to auto-reply.
 *
 * @param ctx - Bot context.
 * @returns True if an auto-reply was sent; otherwise, false.
 */
async function autoReply(ctx: Context): Promise<boolean> {
  const {
    config: {
      autoreply,
      use_llm: useLlm,
      autoreply_ignore_case: ignoreCase,
      autoreply_whole_word: wholeWord,
    },
  } = cache;
  const messageText = ctx.message.text.toString();

  if (autoreply && autoreply.length > 0 && autoreply[0]?.question) {
    // Check common auto-reply questions
    const match = findAutoReply(messageText, autoreply, ignoreCase, wholeWord);
    if (match) {
      reply(ctx, createAutoReplyMessage(match.answer, ctx));
      return true;
    }
  }

  // Fallback to LLM response if enabled
  if (useLlm) {
    const response = await llm.getResponseFromLLM(ctx);
    if (response !== null) {
      reply(ctx, createAutoReplyMessage(response, ctx));
      return true;
    }
  }
  return false;
}

// Tickets whose triage is still running
const inTriage = new Set<number>();

/**
 * Classifies the message with AI, stores the result in the ticket and puts it in front of
 * the message for staff.
 */
async function triageMessage(ticket: ISupportee, ctx: Context): Promise<void> {
  if (inTriage.has(ticket.ticketId)) return;
  inTriage.add(ticket.ticketId);
  try {
    await triage.analyzeMessage(ctx.message.text, ticket.ticketId);
  } finally {
    inTriage.delete(ticket.ticketId);
  }

  // Refresh ticket data with triage results
  const refreshedTicket = await db.getTicketById(ticket.ticketId, ctx.session.groupCategory);
  if (!refreshedTicket) return;
  (ctx.session as any).ticketData = {
    priority: refreshedTicket.priority,
    assigned_to: refreshedTicket.assigned_to,
    tags: refreshedTicket.tags || [],
  };

  // Add triage prefix to the message for staff
  const triagePrefix = triage.formatTriagePrefix({
    category: refreshedTicket.triage_category,
    priority: refreshedTicket.priority as import('./interfaces').TicketPriority,
    summary: refreshedTicket.triage_summary || '',
    sentimentScore: refreshedTicket.sentiment_score || 3,
  });
  // Prepend triage info to the formatted message by modifying context temporarily
  if (triagePrefix) ctx.message.text = triagePrefix + ctx.message.text;
}

/**
 * Does what every accepted text needs before it goes to staff: statistics, conversation
 * memory and, for a new ticket, triage and the webhook. None of this depends on the spam
 * limit, whose count may have started with a file.
 */
async function recordText(ticket: ISupportee, ctx: Context, autoReplyInfo?: string): Promise<void> {
  // Store ticket data on session for formatting (priority, assignment, tags)
  (ctx.session as any).ticketData = {
    priority: ticket.priority,
    assigned_to: ticket.assigned_to,
    tags: ticket.tags || [],
  };
  if (autoReplyInfo) {
    await remember(ticket, ctx, ctx.message.text);
    return;
  }
  const isNew = await countForStatistics(ticket);
  // A ticket opened by a file is classified by its first text
  if (cache.config.auto_triage && (isNew || ticket.sentiment_score == null)) await triageMessage(ticket, ctx);
  await remember(ticket, ctx, ctx.message.text);
  if (isNew) await announce(ticket, ctx, ctx.message.text);
}

/**
 * Processes a ticket by sending confirmation and forwarding it to staff and group chats.
 *
 * @param ticket - The ticket retrieved from the database.
 * @param ctx - Bot context.
 * @param chatId - The chat id for sending confirmation.
 * @param autoReplyInfo - Optional auto-reply info.
 * @param confirm - Whether the user may get the confirmation message.
 * @returns Whether the message reached staff.
 */
async function processTicket(
  ticket: ISupportee,
  ctx: Context,
  chatId: string,
  autoReplyInfo?: string,
  confirm = true,
): Promise<boolean> {
  const { config } = cache;

  // Send ticket message to staff chat and, if a category was picked, to its group
  const groupOptions = config.allow_private
    ? {
      parse_mode: 'none',
      reply_markup: buildInlineKeyboard(ctx.message.from.id, ticket.ticketId),
    }
    : { parse_mode: config.parse_mode };
  const { delivered, messageId } = await sendToStaff(ticket, ctx, autoReplyInfo, groupOptions);
  if (messageId) {
    db.addIdAndName(ticket.ticketId, messageId, ctx.message.from.first_name);
  }

  // Send confirmation if applicable
  if (
    delivered &&
    confirm &&
    !autoReplyInfo &&
    config.autoreply_confirmation &&
    (ctx.session.lastContactDate === undefined ||
      ctx.session.lastContactDate < Date.now() - TIME_BETWEEN_CONFIRMATION_MESSAGES)
  ) {
    ctx.session.lastContactDate = Date.now();
    sendMessage(chatId, ticket.messenger, withTicketId(config.language.confirmationMessage, ticket)).catch(log.error);
  }
  return delivered;
}

/** Adds the ticket id and reference code to a text for the user, as far as they are shown to users. */
function withTicketId(text: string, ticket: ISupportee): string {
  const { config } = cache;
  return text +
    '\n' +
    (config.show_user_ticket
      ? `${config.language.ticket} #T${ticket.ticketId.toString().padStart(6, '0')}`
      : '') +
    userRefCodeLine(ticket.ticketId, ticket.messenger);
}

/** Tells a user whose message went to staff outside business hours that the answer will take a while. */
function sendOfflineNotice(ticket: ISupportee, ctx: Context): void {
  const user = `${ctx.messenger}:${ctx.message.from.id}`;
  if ((offlineNotices.get(user) ?? 0) > Date.now() - TIME_BETWEEN_OFFLINE_NOTICES) return;
  offlineNotices.set(user, Date.now());
  reply(ctx, withTicketId(workflows.offlineNotice(), ticket)).catch(log.error);
}

/**
 * Sends a user's text to the staff chat and to the group of the category they picked. When
 * it reaches neither, the user is told, so that they do not wait for an answer.
 */
async function sendToStaff(
  ticket: ISupportee,
  ctx: Context,
  autoReplyInfo?: string,
  groupOptions?: Record<string, unknown>,
): Promise<{ delivered: boolean; messageId: string | null }> {
  const { config } = cache;
  // Every part of a long text has the header, so staff can reply to any of them
  const format = (part: string) => formatMessageAsTicket(ticket.ticketId, ctx, autoReplyInfo, part);
  // Telegram fails with an error, the other messengers answer null
  const send = (chatId: string | number, messenger: string, options?: Record<string, unknown>) =>
    sendLongText(chatId, messenger, ctx.message.text, format, options).catch((err) => {
      log.error('Could not send a message to staff:', err);
      return null;
    });
  const group = categoryGroup(ctx);
  const [messageId, groupMessageId] = await Promise.all([
    send(config.staffchat_id, config.staffchat_type),
    group ? send(group, ticket.messenger, groupOptions) : null,
  ]);
  const delivered = messageId !== null || groupMessageId !== null;
  if (!delivered) {
    reply(ctx, config.language.notDelivered, {}).catch(log.error);
  }
  return { delivered, messageId };
}

/**
 * Handles ticket processing with spam protection and business hours check.
 *
 * @param ctx - Bot context.
 * @param chat - Chat object containing an id.
 */
async function chat(ctx: Context, chat: { id: string }) {
  const { config } = cache;

  // Outside business hours staff only get the message with forward_messages
  const isOpen = workflows.isWithinBusinessHours();
  if (isOpen) {
    offlineNotices.clear();
  } else if (!workflows.forwardsOutsideBusinessHours()) {
    reply(ctx, workflows.offlineNotice());
    return;
  }

  // Kept in this call: other users' messages are handled at the same time
  const userId = ctx.message.from.id;
  const isAutoReply = await autoReply(ctx);
  if (isAutoReply && !config.show_auto_replied) return;
  const autoReplyInfo = isAutoReply ? config.language.automatedReplySent : undefined;

  // Ensure the user's ticket is tracked
  if (cache.ticketIDs[userId] === undefined) {
    cache.ticketIDs[userId] = userId;
  }
  cache.ticketStatus[userId] = true;

  const verdict = countMessage(ctx);
  if (verdict === 'first') {
    const ticket = await db.getTicketByUserId(chat.id, ctx.session.groupCategory);
    if (ticket) {
      await recordText(ticket, ctx, autoReplyInfo);
      const delivered = await processTicket(ticket, ctx, chat.id, autoReplyInfo, isOpen);
      if (delivered && !isOpen && !autoReplyInfo) sendOfflineNotice(ticket, ctx);
    }
  } else if (verdict === 'ok') {
    const ticket = await db.getTicketByUserId(userId, ctx.session.groupCategory);
    if (!ticket) return;
    await recordText(ticket, ctx, autoReplyInfo);
    const { delivered } = await sendToStaff(ticket, ctx, autoReplyInfo);
    if (delivered && !isOpen && !autoReplyInfo) sendOfflineNotice(ticket, ctx);
  } else if (verdict === 'limit') {
    sendMessage(chat.id, ctx.messenger, config.language.blockedSpam).catch(log.error);
  }

  // For debugging; what users write and who they are does not belong in the log
  const logTicket = await db.getTicketByUserId(userId, ctx.session.groupCategory);
  if (logTicket) log.info(`Message for #T${logTicket.ticketId}`);
}

export { chat, findAutoReply };
