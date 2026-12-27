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

/** Records a file of a user like a text. */
export async function recordFile(ticket: ISupportee, ctx: Context, type: string): Promise<void> {
  const text = `[${type}] ${ctx.message.caption || ''}`.trim();
  const isNew = await countForStatistics(ticket);
  await remember(ticket, ctx, text);
  if (isNew) await announce(ticket, ctx, text);
}
