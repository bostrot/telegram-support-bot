import cache from './cache';
import { resetSpamLimit } from './spam';
import * as middleware from './middleware';
import * as db from './db';
import { Context } from './interfaces';
import { ISupportee } from './db';
import * as log from './logger'
import * as webhooks from './webhooks';
import * as analytics from './analytics';
import * as team from './team';
import { isTrustedReply, mayHandle } from './staffgroup';
import { Position, sendLongText } from './longtext';

const escapeRegex = (str: string): string => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Generates a ticket message.
 *
 * @param name - The name to include in the message.
 * @param message - The message object.
 * @param position - Of a split text, only the first part has the greeting and the last one the regards.
 * @returns The formatted ticket message.
 */
function ticketMsg(
  name: string,
  message: { text: any; from: { first_name: any } },
  { first, last }: Position = { first: true, last: true },
): string {
  const esc = middleware.strictEscape;
  const { config } = cache;
  if (config.clean_replies) {
    return esc(message.text);
  }
  const greeting = first ? `${config.language.dear}${name ? ` ${esc(name)}` : ''},\n\n` : '';
  if (!last) return `${greeting}${esc(message.text)}`;
  const sender = config.anonymous_replies ? config.language.regardsGroup : esc(message.from.first_name);
  return `${greeting}${esc(message.text)}\n\n${config.language.regards}\n${sender}`;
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
 * Sends a private reply to a user.
 *
 * @param ctx - The bot context.
 * @param msg - The message object (defaults to ctx.message if empty).
 */
async function privateReply(ctx: Context, msg: any = {}) {
  if (Object.keys(msg).length === 0) {
    msg = ctx.message;
  }
  const noteText = internalNote(msg.text || '');
  if (noteText !== null && await isStaffInPrivateChat(ctx)) {
    await team.addInternalNoteCommand(ctx, Number(ctx.session.modeData.ticketid), noteText);
    return;
  }

  const { session, messenger, from, chat } = ctx;
  const { modeData } = session;
  const sent = await sendLongText(
    modeData.userid,
    messenger,
    msg.text,
    (part, position) => ticketMsg(modeData.name ?? '', { ...msg, text: part }, position),
    {
      parse_mode: cache.config.parse_mode,
      reply_markup: cache.config.direct_reply
        ? {
          html: '',
          inline_keyboard: [
            [{ text: cache.config.language.replyPrivate, url: `https://t.me/${from.username}` }],
          ],
        }
        : middleware.buildInlineKeyboard(from.id, modeData.ticketid),
    },
  ).catch(notSent);
  // Tell the sender the result
  const { msg_sent: done, msg_not_sent: failed } = cache.config.language;
  middleware.sendMessage(chat.id, messenger, sent === null ? failed : done, {}).catch(log.error);
}

/** Telegram fails with an error, the other messengers answer null. */
function notSent(err: unknown): null {
  log.error('Could not send a message:', err);
  return null;
}

/**
 * Extracts the ticket ID from the reply text.
 *
 * @param replyText - The text from which to extract the ticket ID.
 * @returns The extracted ticket ID or null if not found.
 */
function extractTicketId(replyText: string): string | null {
  const { language } = cache.config;
  let match = replyText.match(new RegExp(`#T(.*) ${escapeRegex(language.from)}`));
  if (!match) {
    match = replyText.match(new RegExp(`#T(.*)\\n${escapeRegex(language.from)}`));
  }
  return match ? match[1].trim() : null;
}

/**
 * Extracts the supportee's Telegram user ID from a forwarded ticket message.
 * Handles both MarkdownV2/HTML link formats and plain text fallback.
 *
 * @param replyText - The original forwarded ticket message text.
 * @returns The extracted user ID or null if not found.
 */
function extractSupporteeId(replyText: string): string | null {
  // Try to extract from tg://user?id=<id> link (MarkdownV2 / HTML format)
  const linkMatch = replyText.match(/tg:\/\/user\?id=(\d+)/);
  if (linkMatch) return linkMatch[1];

  // Fallback: try [name](tg://user?id=<id>) Markdown pattern
  const mdMatch = replyText.match(/\[.*?\]\(tg:\/\/user\?id=(\d+)\)/);
  if (mdMatch) return mdMatch[1];

  return null;
}

/**
 * Extracts the name from the reply text.
 *
 * @param replyText - The text from which to extract the name.
 * @returns The extracted name or null if not found.
 */
function extractName(replyText: string): string | null {
  const { language } = cache.config;
  const match = replyText.match(new RegExp(`${escapeRegex(language.from)} (.*) ${escapeRegex(language.language)}`));
  return match ? match[1].trim() : null;
}

/**
 * Finds the parent category of the (sub)category a ticket was routed to (#79).
 * Matches by the ticket's category name or by the group the reply was written in.
 */
function findParentCategory(ticketCategory: string | null, chatId: string | number) {
  const { categories } = cache.config;
  if (!Array.isArray(categories)) return null;
  for (const category of categories) {
    if (!Array.isArray(category.subgroups) || category.subgroups.length === 0) continue;
    const matches = category.subgroups.some(
      (sub) => sub.name === ticketCategory || String(sub.group_id) === String(chatId),
    );
    if (matches && category.group_id && String(category.group_id) !== String(chatId)) {
      return category;
    }
  }
  return null;
}

/**
 * Mirrors a staff reply into the parent category group so supervisors can follow
 * subcategory traffic (forward_replies_to_parent, #79).
 */
async function forwardReplyToParent(ctx: Context, ticket: ISupportee, staffMessage: string): Promise<void> {
  if (!cache.config.forward_replies_to_parent) return;
  const parent = findParentCategory(ticket.category, ctx.chat.id);
  if (!parent) return;
  const esc = middleware.strictEscape;
  const { language, staffchat_type } = cache.config;
  const header = `${language.ticket} #T${ticket.ticketId.toString().padStart(6, '0')} ${language.acceptedBy} ${esc(ctx.message.from.first_name)}:`;
  await sendLongText(parent.group_id, staffchat_type, staffMessage, (part) => `${header}\n\n${esc(part)}`).catch(log.error);
}

/**
 * Finds the ticket a staff message answers, for texts and files alike.
 *
 * @param ctx - The bot context.
 * @returns undefined when the message answers nothing, null when no ticket belongs to the
 *   message it replies to or the ticket is not for this group.
 */
async function findRepliedTicket(ctx: Context): Promise<ISupportee | null | undefined> {
  const replyMsg = ctx.message?.reply_to_message;
  if (!replyMsg) return undefined;

  const replyText = replyMsg.text || replyMsg.caption;
  const replyMessageId = ctx.message.external_reply?.message_id;
  if (!replyText && !replyMessageId) return undefined;
  if (!isTrustedReply(ctx)) return undefined;

  let ticket: ISupportee | null = null;
  if (replyMessageId) {
    ticket = await db.getTicketByInternalId(replyMessageId);
  }

  // If internal ID lookup failed, try regex extraction from text
  if (!ticket && replyText) {
    // The number is enough: a ticket of a category is answered here like any other
    const ticketId = parseInt(extractTicketId(replyText) ?? '', 10);
    if (ticketId) ticket = await db.findTicket(ticketId);
  }

  // If regex also failed, try to find the supportee by extracting their Telegram ID from the forwarded message
  if (!ticket && replyText) {
    const supporteeId = extractSupporteeId(replyText);
    if (supporteeId) {
      ticket = await db.getTicketByUserId(supporteeId, ctx.session.groupCategory);
    }
  }
  // A banned user gets no answers until the ban is lifted
  return ticket?.ticketId && ticket.status !== 'banned' && mayHandle(ctx, ticket) ? ticket : null;
}

/** The name of the user a ticket belongs to, for the staff chat. */
function customerName(ctx: Context, ticket: ISupportee): string | null {
  const replyMsg = ctx.message.reply_to_message;
  return ticket.name || extractName(replyMsg.text || replyMsg.caption || '');
}

/**
 * The text of an internal note (`!note` or `!internal` prefix, in any case, followed by white
 * space, a colon, a comma or nothing), or null for a message that is meant for the user.
 * Only for messages of staff: what a user writes is never a note.
 */
function internalNote(message: string): string | null {
  const match = message.match(/^\s*!(?:note|internal)(?:[\s:,]+([\s\S]*))?$/i);
  return match && (match[1] ?? '').trim();
}

/**
 * Handles staff chat replies to tickets.
 *
 * @param ctx - The bot context.
 */
async function chat(ctx: Context) {
  if (!ctx.session.admin) {
    return;
  }

  const ticket = await findRepliedTicket(ctx);
  if (ticket === undefined) return;
  if (!ticket) {
    middleware.reply(ctx, cache.config.language.ticketClosedError);
    return;
  }
  const { ticketId } = ticket;
  const name = customerName(ctx, ticket);
  if (!name) return;

  // Check for internal note prefix (!note or !internal)
  const staffMessage = ctx.message.text || '';
  const noteText = internalNote(staffMessage);
  if (noteText !== null) {
    await team.addInternalNoteCommand(ctx, ticketId, noteText);
    return;
  }

  // Apply translation if enabled
  const isWeb = middleware.isWebVisitor(ticket.userid, ticket.messenger);
  let answer = staffMessage;
  if (cache.config.translate_enabled && !isWeb) {
    answer = await import('./addons/llm.js').then(m => m.translateText(staffMessage)) || staffMessage;
  }
  const sent = await sendLongText(
    ticket.userid,
    ticket.messenger,
    answer,
    (part, position) => ticketMsg(name, { text: part, from: ctx.message.from }, position),
  ).catch(notSent);

  const { language, staffchat_type: staffchatType } = cache.config;
  const esc = middleware.strictEscape;
  if (sent === null) {
    // The user still waits for an answer: the ticket stays open and unanswered
    const paddedId = ticketId.toString().padStart(6, '0');
    const reason = isWeb ? 'Web chat already closed.' : esc(language.msg_not_sent);
    middleware.sendMessage(ctx.chat.id, staffchatType, `${language.ticket} #T${paddedId}: ${reason}`).catch(log.error);
    return;
  }

  // Mark ticket as no longer active
  cache.ticketStatus[ticketId] = false;

  // Set first response time if not already set
  if (!ticket.first_response_at) {
    await db.setFirstResponseAt(ticketId);
  }

  // Log conversation memory
  const senderId = ctx.from.id.toString();
  await db.addTicketMessage(ticketId, 'staff', senderId, staffMessage);

  middleware.sendMessage(ctx.chat.id, staffchatType, `${language.msg_sent} ${esc(name)}`).catch(log.error);
  log.info(`Answer to #T${ticketId}`);
  resetSpamLimit(ticket.userid);

  // Mirror the reply to the parent category group if configured
  await forwardReplyToParent(ctx, ticket, staffMessage);

  // Record analytics event for staff reply
  await db.recordAnalyticsEvent('staff_reply', ticketId, senderId);

  // Fire webhook for ticket reply
  await webhooks.webhooks.ticketReplied(ticketId, senderId, staffMessage.substring(0, 200));

  // Auto-close the ticket if enabled
  if (cache.config.auto_close_tickets) {
    await db.add(String(ticketId), 'closed', '', ticket.messenger);
    await db.setClosedAt(ticketId);
    await db.recordAnalyticsEvent('ticket_closed', ticketId, senderId);
    await webhooks.webhooks.ticketClosed(ticketId, senderId.toString());

    // Send CSAT survey on close
    await analytics.sendCSATSurvey(ticket.userid, ticket.messenger, ticketId);
  }
}

export { privateReply, isStaffInPrivateChat, chat, findRepliedTicket, customerName, internalNote, ticketMsg, extractSupporteeId, findParentCategory, forwardReplyToParent };
