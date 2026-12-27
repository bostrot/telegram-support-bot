import * as db from './db';
import { Context } from './interfaces';
import { ISupportee } from './db';
import { oneAtATime } from './queue';
import * as webhooks from './webhooks';

/**
 * Counts a message of a user for the statistics.
 *
 * @returns Whether the message opened the ticket: it is the first one ever, or the first
 *   since the ticket was closed. This does not depend on how much the user wrote lately.
 */
export function countForStatistics(ticket: ISupportee): Promise<boolean> {
  // The files of an album arrive together, and only one of them opens the ticket
  return oneAtATime(`ticket ${ticket.ticketId}`, async () => {
    const isNew = await db.isNewTicket(ticket.ticketId);
    await db.recordAnalyticsEvent('ticket_created', ticket.ticketId, null);
    return isNew;
  });
}

/** Keeps a message of a user in the conversation memory. */
export function remember(ticket: ISupportee, ctx: Context, text: string): Promise<void> {
  return db.addTicketMessage(ticket.ticketId, 'user', String(ctx.message.from.id), text);
}

/** Tells the configured webhooks about a new ticket. */
export function announce(ticket: ISupportee, ctx: Context, text: string): Promise<void> {
  return webhooks.webhooks.ticketCreated(ticket.ticketId, String(ctx.message.from.id), text.substring(0, 200));
}

/** Keeps a file in the conversation memory, an album as one message like the user sent it. */
function rememberFile(ticket: ISupportee, ctx: Context, file: string, caption: string): Promise<void> {
  const { media_group_id: album, from } = ctx.message;
  if (!album) return remember(ticket, ctx, `${file} ${caption}`.trim());
  // The files of an album arrive together, and only one of them makes the entry
  return oneAtATime(`memory ${ticket.ticketId}`, () =>
    db.addAlbumMessage(ticket.ticketId, String(from.id), album, file, caption));
}

/** Records a file of a user like a text. */
export async function recordFile(ticket: ISupportee, ctx: Context, type: string): Promise<void> {
  const file = `[${type}]`;
  const caption = ctx.message.caption || '';
  const text = `${file} ${caption}`.trim();
  const isNew = await countForStatistics(ticket);
  await rememberFile(ticket, ctx, file, caption);
  if (isNew) await announce(ticket, ctx, text);
}
