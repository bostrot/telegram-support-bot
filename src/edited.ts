import cache from './cache';
import * as db from './db';
import * as middleware from './middleware';
import { Context } from './interfaces';
import * as log from './logger';
import { categoryGroup } from './categorygroup';
import { sendLongText } from './longtext';

/**
 * Forwards an edited user message to the staff chat (forward_edited_messages, #147).
 *
 * Only edits of users in private chats are handled: the staff chat gets a new message
 * marked as edited, so the ticket history stays complete. Staff edits are not forwarded
 * because the reply already reached the user.
 *
 * @returns true when a notification was sent.
 */
export async function handleEditedMessage(ctx: Context): Promise<boolean> {
  const { config } = cache;
  if (!config.forward_edited_messages) return false;

  const msg = ctx.editedMessage;
  if (!msg || !msg.text) return false;
  if (ctx.chat.type !== 'private' || ctx.session.admin) return false;

  const userId = msg.from.id.toString();
  const ticket = await db.getTicketByUserId(userId, ctx.session.groupCategory);
  if (!ticket || ticket.status !== 'open') return false;

  const esc = middleware.strictEscape;
  const paddedId = ticket.ticketId.toString().padStart(6, '0');
  const name = config.anonymous_tickets
    ? msg.from.first_name
    : `[${esc(msg.from.first_name)}](tg://user?id=${userId})`;
  const format = (part: string) => `${config.language.ticket} #T${paddedId} ${config.language.from} ${name} ${config.language.editedMessage}:\n\n${esc(part)}`;

  await sendLongText(config.staffchat_id, config.staffchat_type, msg.text, format).catch(log.error);
  const group = categoryGroup(ctx);
  if (group) {
    await sendLongText(group, ticket.messenger, msg.text, format).catch(log.error);
  }

  await db.addTicketMessage(ticket.ticketId, 'user', userId, `[${config.language.editedMessage}] ${msg.text}`);
  return true;
}
