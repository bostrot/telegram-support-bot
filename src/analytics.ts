import cache from './cache';
import * as db from './db';
import * as middleware from './middleware';
import { Context } from './interfaces';
import * as log from './logger'

/**
 * Records a CSAT rating for a ticket.
 */
export async function recordCSATRating(
    ticketId: number,
    rating: number,
    comment: string = '',
): Promise<void> {
    await db.recordCSAT(ticketId, rating, comment);
}

/**
 * Sends a CSAT survey to the user when their ticket is closed.
 */
export async function sendCSATSurvey(userId: string | number, messenger: string, ticketId: number): Promise<void> {
    // Web chat visitors have no buttons to answer with
    if (!cache.config.enable_csat || middleware.isWebVisitor(userId, messenger)) return;

    const msg = cache.config.language.csatRatingRequest || 'How would you rate your support experience?';

    // Build inline keyboard with star ratings
    const keyboard = {
        parse_mode: cache.config.parse_mode,
        reply_markup: {
            inline_keyboard: [
                [{ text: '⭐', callback_data: `csat:${ticketId}:1` }],
                [{ text: '⭐⭐', callback_data: `csat:${ticketId}:2` }],
                [{ text: '⭐⭐⭐', callback_data: `csat:${ticketId}:3` }],
                [{ text: '⭐⭐⭐⭐', callback_data: `csat:${ticketId}:4` }],
                [{ text: '⭐⭐⭐⭐⭐', callback_data: `csat:${ticketId}:5` }],
            ],
        },
    };

    await middleware.sendMessage(userId, messenger, msg, keyboard);
}

/**
 * Handles CSAT rating callback from user.
 */
export async function handleCSATCallback(ticketId: number, rating: number): Promise<void> {
    await recordCSATRating(ticketId, rating);
}

/**
 * Returns the minutes staff took to answer each time a user was left waiting.
 *
 * A wait starts with the first user message (`ticket_created` event) after
 * the previous staff reply and ends with the next `staff_reply` on the same
 * ticket. A close (`ticket_closed`) without a reply ends the wait unanswered.
 */
export function firstResponseMinutes(
    createdEvents: Array<{ ticketId: number; timestamp: Date | string }>,
    replyEvents: Array<{ ticketId: number; timestamp: Date | string }>,
    closedEvents: Array<{ ticketId: number; timestamp: Date | string }> = [],
): number[] {
    const kinds = { created: 0, reply: 1, closed: 2 };
    const events = [
        ...createdEvents.map((e) => ({ ...e, kind: kinds.created })),
        ...replyEvents.map((e) => ({ ...e, kind: kinds.reply })),
        ...closedEvents.map((e) => ({ ...e, kind: kinds.closed })),
    ].map((e) => ({ ticketId: e.ticketId, kind: e.kind, time: new Date(e.timestamp).getTime() }))
        // On equal timestamps the user message comes first, then reply, then close.
        .sort((a, b) => a.time - b.time || a.kind - b.kind);

    const waitingSince = new Map<number, number>();
    const minutes: number[] = [];
    for (const event of events) {
        if (event.kind === kinds.created) {
            if (!waitingSince.has(event.ticketId)) waitingSince.set(event.ticketId, event.time);
            continue;
        }
        const since = waitingSince.get(event.ticketId);
        waitingSince.delete(event.ticketId);
        if (event.kind === kinds.reply && since !== undefined) {
            minutes.push((event.time - since) / 60000);
        }
    }
    return minutes;
}

/**
 * Calculates average first response time in minutes for a given period.
 */
export async function getAverageResponseTime(startDate?: Date, endDate?: Date): Promise<number | null> {
    try {
        const createdEvents = await db.getAnalyticsEvents('ticket_created', startDate, endDate);
        const replyEvents = await db.getAnalyticsEvents('staff_reply', startDate, endDate);
        const closedEvents = await db.getAnalyticsEvents('ticket_closed', startDate, endDate);

        const minutes = firstResponseMinutes(createdEvents, replyEvents, closedEvents);
        if (minutes.length === 0) return null;

        const total = minutes.reduce((sum, m) => sum + m, 0);
        return Math.round(total / minutes.length * 10) / 10;
    } catch (err) {
        log.error('Error calculating average response time:', err);
        return null;
    }
}

/**
 * Returns the minutes each ticket stayed open until staff closed it.
 *
 * `ticket_created` is recorded for every forwarded user message, so a ticket
 * opens with the first user message after the previous close (or ever) and
 * is resolved by the next `ticket_closed` on the same ticket. Tickets still
 * open are left out; a close without a user message before it is ignored.
 */
export function resolutionMinutes(
    createdEvents: Array<{ ticketId: number; timestamp: Date | string }>,
    closedEvents: Array<{ ticketId: number; timestamp: Date | string }>,
): number[] {
    const events = [
        ...createdEvents.map((e) => ({ ticketId: e.ticketId, closed: false, time: new Date(e.timestamp).getTime() })),
        ...closedEvents.map((e) => ({ ticketId: e.ticketId, closed: true, time: new Date(e.timestamp).getTime() })),
    ]
        // On equal timestamps the user message comes before the close.
        .sort((a, b) => a.time - b.time || Number(a.closed) - Number(b.closed));

    const openSince = new Map<number, number>();
    const minutes: number[] = [];
    for (const event of events) {
        if (!event.closed) {
            if (!openSince.has(event.ticketId)) openSince.set(event.ticketId, event.time);
            continue;
        }
        const since = openSince.get(event.ticketId);
        openSince.delete(event.ticketId);
        if (since !== undefined) minutes.push((event.time - since) / 60000);
    }
    return minutes;
}

/**
 * Calculates average resolution time in minutes for a given period (see
 * `resolutionMinutes`).
 */
export async function getAverageResolutionTime(startDate?: Date, endDate?: Date): Promise<number | null> {
    try {
        const createdEvents = await db.getAnalyticsEvents('ticket_created', startDate, endDate);
        const closedEvents = await db.getAnalyticsEvents('ticket_closed', startDate, endDate);

        const minutes = resolutionMinutes(createdEvents, closedEvents);
        if (minutes.length === 0) return null;

        const total = minutes.reduce((sum, m) => sum + m, 0);
        return Math.round(total / minutes.length * 10) / 10;
    } catch (err) {
        log.error('Error calculating average resolution time:', err);
        return null;
    }
}

/**
 * Formats a number of minutes as hours and minutes, e.g. 90 -> "1h 30m".
 */
export function formatHoursMinutes(totalMinutes: number): string {
    const rounded = Math.round(totalMinutes);
    return `${Math.floor(rounded / 60)}h ${rounded % 60}m`;
}

/**
 * Gets the average CSAT rating for a given period.
 */
export async function getAverageCSAT(startDate?: Date, endDate?: Date): Promise<number | null> {
    try {
        const events = await db.getAnalyticsEvents('csat.rated', startDate, endDate);
        if (events.length === 0) return null;

        const totalRating = events.reduce((sum, e) => sum + (e.metadata?.rating || 0), 0);
        return Math.round(totalRating / events.length * 10) / 10;
    } catch (err) {
        log.error('Error calculating average CSAT:', err);
        return null;
    }
}

/**
 * Counts support requests from analytics events.
 *
 * `ticket_created` is recorded for every forwarded user message, so counting
 * events counts messages. A ticket counts once, no matter how many messages
 * the user sent; when it is closed (`ticket_closed`) and the user writes
 * again, that is a new request and counts again.
 */
export function countTickets(
    createdEvents: Array<{ ticketId: number; timestamp: Date | string }>,
    closedEvents: Array<{ ticketId: number; timestamp: Date | string }> = [],
): number {
    const events = [
        ...createdEvents.map((e) => ({ ticketId: e.ticketId, closed: false, time: new Date(e.timestamp).getTime() })),
        ...closedEvents.map((e) => ({ ticketId: e.ticketId, closed: true, time: new Date(e.timestamp).getTime() })),
    ]
        // On equal timestamps the user message comes before the close.
        .sort((a, b) => a.time - b.time || Number(a.closed) - Number(b.closed));

    const open = new Set<number>();
    let count = 0;
    for (const event of events) {
        if (event.closed) {
            open.delete(event.ticketId);
        } else if (!open.has(event.ticketId)) {
            open.add(event.ticketId);
            count++;
        }
    }
    return count;
}

/**
 * Gets the number of tickets users wrote in during a given period (see
 * `countTickets`).
 */
export async function getTicketCount(startDate?: Date, endDate?: Date): Promise<number> {
    try {
        const createdEvents = await db.getAnalyticsEvents('ticket_created', startDate, endDate);
        if (createdEvents.length === 0) return 0;
        const closedEvents = await db.getAnalyticsEvents('ticket_closed', startDate, endDate);
        return countTickets(createdEvents, closedEvents);
    } catch (err) {
        log.error('Error getting ticket count:', err);
        return 0;
    }
}

/**
 * Gets per-agent statistics for a given period.
 */
export async function getAgentStats(startDate?: Date, endDate?: Date): Promise<Array<{ agent_id: string; ticketsResolved: number; avgResponseTime: number | null }>> {
    try {
        const replyEvents = await db.getAnalyticsEvents('staff_reply', startDate, endDate);
        const closedEvents = await db.getAnalyticsEvents('ticket_closed', startDate, endDate);

        const agentMap = new Map<string, { ticketsResolved: number; responseTimes: number[] }>();

        for (const event of replyEvents) {
            if (!event.agent_id) continue;
            if (!agentMap.has(event.agent_id)) {
                agentMap.set(event.agent_id, { ticketsResolved: 0, responseTimes: [] });
            }
        }

        for (const event of closedEvents) {
            if (!event.agent_id) continue;
            const stats = agentMap.get(event.agent_id);
            if (stats) {
                stats.ticketsResolved++;
            } else {
                agentMap.set(event.agent_id, { ticketsResolved: 1, responseTimes: [] });
            }
        }

        return Array.from(agentMap.entries()).map(([agentId, stats]) => ({
            agent_id: agentId,
            ticketsResolved: stats.ticketsResolved,
            avgResponseTime: null, // TODO: calculate from staff_reply events per agent
        }));
    } catch (err) {
        log.error('Error getting agent stats:', err);
        return [];
    }
}

/**
 * Generates a daily summary message for the staff chat. Its ticket count covers
 * the last 24 hours: counted from midnight, a summary posted in the morning
 * would leave out the previous working day.
 */
export async function generateDailySummary(): Promise<string> {
    const now = new Date();
    const dayAgo = new Date(now.getTime() - 86400000);
    const weekAgo = new Date(now.getTime() - 7 * 86400000);

    const dayCount = await getTicketCount(dayAgo, now);
    const weekCount = await getTicketCount(weekAgo, now);
    const avgResponseTime = await getAverageResponseTime(weekAgo, now);
    const avgResolutionTime = await getAverageResolutionTime(weekAgo, now);
    const avgCSAT = await getAverageCSAT(weekAgo, now);

    let summary = `📊 *Daily Support Summary*\n\n`;
    summary += `📋 Tickets in the last 24 hours: ${dayCount}\n`;
    summary += `📈 Tickets this week: ${weekCount}\n`;

    if (avgResponseTime !== null) {
        summary += `⏱️ Avg first response: ${avgResponseTime} min\n`;
    }
    if (avgResolutionTime !== null) {
        summary += `✅ Avg resolution: ${formatHoursMinutes(avgResolutionTime)}\n`;
    }
    if (avgCSAT !== null) {
        summary += `⭐ CSAT score: ${avgCSAT}/5.0\n`;
    }

    return summary;
}

/**
 * Sends the daily summary to the staff chat. With `daily_summary_skip_empty`,
 * nothing is posted when no user wrote in the last 24 hours.
 */
export async function sendDailySummary(): Promise<void> {
    try {
        if (cache.config.daily_summary_skip_empty) {
            const dayAgo = new Date(Date.now() - 86400000);
            if (await getTicketCount(dayAgo, new Date()) === 0) {
                log.info('Daily summary skipped: no user messages in the last 24 hours (daily_summary_skip_empty).');
                return;
            }
        }
        const summary = await generateDailySummary();
        await middleware.sendMessage(
            cache.config.staffchat_id,
            cache.config.staffchat_type,
            summary,
            { parse_mode: cache.config.parse_mode },
        );
        log.info('Daily summary sent to staff chat.');
    } catch (err) {
        log.error('Error sending daily summary:', err);
    }
}

/**
 * Shows analytics stats command for staff.
 */
export async function showStatsCommand(ctx: Context): Promise<void> {
    const weekAgo = new Date(Date.now() - 7 * 86400000);

    const todayCount = await getTicketCount(new Date(new Date().toDateString()), new Date());
    const weekCount = await getTicketCount(weekAgo, new Date());
    const avgResponseTime = await getAverageResponseTime(weekAgo, new Date());
    const avgResolutionTime = await getAverageResolutionTime(weekAgo, new Date());
    const avgCSAT = await getAverageCSAT(weekAgo, new Date());

    let stats = `📊 *Support Stats (last 7 days)*\n\n`;
    stats += `📋 Tickets today: ${todayCount}\n`;
    stats += `📈 Tickets this week: ${weekCount}\n`;

    if (avgResponseTime !== null) {
        stats += `⏱️ Avg first response: ${avgResponseTime} min\n`;
    }
    if (avgResolutionTime !== null) {
        stats += `✅ Avg resolution: ${formatHoursMinutes(avgResolutionTime)}\n`;
    }
    if (avgCSAT !== null) {
        stats += `⭐ CSAT score: ${avgCSAT}/5.0\n`;
    }

    middleware.reply(ctx, stats, { parse_mode: cache.config.parse_mode });
}
