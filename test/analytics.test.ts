// Tests for the "Avg first response" figure in /stats and the daily summary.
// It used to read `first_reply` events, which nothing records, so the line
// never appeared; it is now computed from `ticket_created` and `staff_reply`.
const mockReply = jest.fn();
const mockSendMessage = jest.fn();
jest.mock('../src/middleware', () => ({ reply: mockReply, sendMessage: mockSendMessage }));

import cache from '../src/cache';
import * as db from '../src/db';
import {
  countTickets,
  firstResponseMinutes,
  formatHoursMinutes,
  generateDailySummary,
  getAverageResolutionTime,
  getAverageResponseTime,
  getTicketCount,
  resolutionMinutes,
  sendDailySummary,
  showStatsCommand,
} from '../src/analytics';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));
const ev = (ticketId: number, minute: number) => ({ ticketId, timestamp: at(minute) });

/** Serves analytics events by type, like db.getAnalyticsEvents does. */
function mockEvents(byType: Record<string, Array<{ ticketId: number; timestamp: Date }>>) {
  (db.getAnalyticsEvents as jest.Mock).mockImplementation(
    async (type: string) => [...(byType[type] || [])].reverse());
}

afterEach(() => {
  (db.getAnalyticsEvents as jest.Mock).mockReset().mockResolvedValue([]);
  mockReply.mockClear();
  mockSendMessage.mockClear();
});

describe('firstResponseMinutes', () => {
  it('measures from the first waiting user message to the next staff reply', () => {
    // Three user messages, then a reply: one wait of 30 minutes.
    expect(firstResponseMinutes([ev(1, 0), ev(1, 10), ev(1, 20)], [ev(1, 30)])).toEqual([30]);
  });

  it('starts a new wait after staff replied', () => {
    expect(firstResponseMinutes(
        [ev(1, 0), ev(1, 40)],
        [ev(1, 5), ev(1, 45), ev(1, 50)],
    )).toEqual([5, 5]);
  });

  it('keeps tickets apart and ignores replies without a waiting user', () => {
    expect(firstResponseMinutes(
        [ev(1, 0), ev(2, 10)],
        [ev(3, 1), ev(2, 12), ev(1, 20)],
    ).sort((a, b) => a - b)).toEqual([2, 20]);
  });

  it('does not count a wait that ended with a close but no reply', () => {
    expect(firstResponseMinutes([ev(1, 0), ev(1, 60)], [ev(1, 70)], [ev(1, 30)])).toEqual([10]);
  });

  it('leaves unanswered waits out', () => {
    expect(firstResponseMinutes([ev(1, 0)], [])).toEqual([]);
  });
});

describe('getAverageResponseTime', () => {
  it('averages staff_reply times instead of the never-recorded first_reply', async () => {
    mockEvents({ ticket_created: [ev(1, 0), ev(2, 0)], staff_reply: [ev(1, 10), ev(2, 25)] });
    await expect(getAverageResponseTime()).resolves.toBe(17.5);
  });

  it('returns null when nobody was answered', async () => {
    mockEvents({ ticket_created: [ev(1, 0)] });
    await expect(getAverageResponseTime()).resolves.toBeNull();
  });
});

describe('staff-facing stats', () => {
  beforeEach(() => {
    mockEvents({ ticket_created: [ev(1, 0)], staff_reply: [ev(1, 12)] });
  });

  it('/stats shows the average first response', async () => {
    await showStatsCommand({} as any);
    expect(mockReply.mock.calls[0][1]).toContain('Avg first response: 12 min');
  });

  it('the daily summary shows the average first response', async () => {
    await expect(generateDailySummary()).resolves.toContain('Avg first response: 12 min');
  });
});

describe('daily_summary_skip_empty', () => {
  afterEach(() => {
    delete (cache.config as any).daily_summary_skip_empty;
  });

  it('posts the summary on a quiet day by default (old behaviour)', async () => {
    await sendDailySummary();
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(mockSendMessage.mock.calls[0][2]).toContain('Tickets in the last 24 hours: 0');
  });

  it('posts nothing when on and no user wrote in the last 24 hours', async () => {
    (cache.config as any).daily_summary_skip_empty = true;
    await sendDailySummary();
    expect(mockSendMessage).not.toHaveBeenCalled();
    const [type, start, end] = (db.getAnalyticsEvents as jest.Mock).mock.calls[0];
    expect(type).toBe('ticket_created');
    expect(end.getTime() - start.getTime()).toBe(86400000);
  });

  it('still posts when on and a user wrote in the last 24 hours', async () => {
    (cache.config as any).daily_summary_skip_empty = true;
    mockEvents({ ticket_created: [ev(1, 0)] });
    await sendDailySummary();
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
  });
});

// "Tickets today/this week" used to count every forwarded user message,
// because `ticket_created` is recorded per message.
describe('countTickets', () => {
  it('counts a ticket once however many messages the user sent', () => {
    expect(countTickets([ev(1, 0), ev(1, 5), ev(1, 9), ev(2, 3), ev(2, 4)])).toBe(2);
  });

  it('counts again when the user writes after the ticket was closed', () => {
    expect(countTickets([ev(1, 0), ev(1, 5), ev(1, 40), ev(1, 45)], [ev(1, 30)])).toBe(2);
  });

  it('ignores closes without a later message and other tickets\' closes', () => {
    expect(countTickets([ev(1, 0), ev(1, 10)], [ev(1, 20), ev(2, 5)])).toBe(1);
  });

  it('is 0 without user messages', () => {
    expect(countTickets([], [ev(1, 0)])).toBe(0);
  });
});

describe('ticket counts in /stats and the daily summary', () => {
  beforeEach(() => {
    // Two users, seven messages, one ticket closed and written to again.
    mockEvents({
      ticket_created: [ev(1, 0), ev(1, 1), ev(1, 2), ev(2, 3), ev(2, 4), ev(1, 50), ev(1, 51)],
      ticket_closed: [ev(1, 30)],
    });
  });

  it('getTicketCount returns tickets, not messages', async () => {
    await expect(getTicketCount()).resolves.toBe(3);
  });

  it('/stats shows the ticket count', async () => {
    await showStatsCommand({} as any);
    expect(mockReply.mock.calls[0][1]).toContain('Tickets this week: 3');
  });

  it('the daily summary shows the ticket count', async () => {
    await expect(generateDailySummary()).resolves.toContain('Tickets this week: 3');
  });
});

describe('resolutionMinutes', () => {
  it('measures from the first user message of a ticket to its close', () => {
    expect(resolutionMinutes([ev(1, 0), ev(1, 10), ev(1, 20)], [ev(1, 30)])).toEqual([30]);
  });

  it('pairs each close with the messages since the previous close', () => {
    expect(resolutionMinutes([ev(1, 0), ev(1, 600), ev(1, 610)], [ev(1, 30), ev(1, 690)])).toEqual([30, 90]);
  });

  it('leaves out open tickets and closes without a user message', () => {
    expect(resolutionMinutes([ev(1, 0), ev(2, 5)], [ev(3, 1), ev(1, 20)])).toEqual([20]);
  });
});

describe('formatHoursMinutes', () => {
  it('rounds the minutes and never shows 60m', () => {
    expect(formatHoursMinutes(90)).toBe('1h 30m');
    expect(formatHoursMinutes(119.7)).toBe('2h 0m');
    expect(formatHoursMinutes(29.4)).toBe('0h 29m');
  });
});

describe('average resolution in /stats and the daily summary', () => {
  beforeEach(() => {
    // Ticket 1 is solved in 30 minutes, reopened ten hours later and solved
    // again in 90 minutes; ticket 2 is still open.
    mockEvents({
      ticket_created: [ev(1, 0), ev(1, 10), ev(1, 20), ev(2, 5), ev(1, 600), ev(1, 610)],
      ticket_closed: [ev(1, 30), ev(1, 690)],
    });
  });

  it('averages the time each ticket stayed open', async () => {
    await expect(getAverageResolutionTime()).resolves.toBe(60);
  });

  it('the daily summary shows it', async () => {
    await expect(generateDailySummary()).resolves.toContain('Avg resolution: 1h 0m');
  });

  it('/stats shows it', async () => {
    await showStatsCommand({} as any);
    expect(mockReply.mock.calls[0][1]).toContain('Avg resolution: 1h 0m');
  });
});

// The summary is posted in the morning, so "since midnight" left out the whole
// previous working day.
describe('period of the ticket count', () => {
  const eventAt = (ticketId: number, day: number, hour: number) =>
    ({ ticketId, timestamp: new Date(2026, 11, day, hour) });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date(2026, 11, 10, 9, 0));
    // Written before the last summary, yesterday afternoon and this morning.
    const created = [eventAt(1, 9, 8), eventAt(2, 9, 15), eventAt(3, 10, 7)];
    (db.getAnalyticsEvents as jest.Mock).mockImplementation(async (type: string, start: Date, end: Date) =>
      type === 'ticket_created' ? created.filter((e) => e.timestamp >= start && e.timestamp <= end) : []);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('the daily summary covers the last 24 hours, not only the time since midnight', async () => {
    const summary = await generateDailySummary();
    expect(summary).toContain('Tickets in the last 24 hours: 2\n');
    expect(summary).toContain('Tickets this week: 3\n');
  });

  it('/stats keeps counting today since midnight', async () => {
    await showStatsCommand({} as any);
    expect(mockReply.mock.calls[0][1]).toContain('Tickets today: 1\n');
  });
});
