// Tests for the "Avg first response" figure in /stats and the daily summary.
// It used to read `first_reply` events, which nothing records, so the line
// never appeared; it is now computed from `ticket_created` and `staff_reply`.
const mockReply = jest.fn();
const mockSendMessage = jest.fn();
jest.mock('../src/middleware', () => ({ reply: mockReply, sendMessage: mockSendMessage }));

import cache from '../src/cache';
import * as db from '../src/db';
import {
  firstResponseMinutes,
  generateDailySummary,
  getAverageResponseTime,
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
    expect(mockSendMessage.mock.calls[0][2]).toContain('Tickets today: 0');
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
