// The spam limit and new tickets for files and texts, with the real grammY and an in-memory ticket store
/* eslint-disable @typescript-eslint/no-require-imports */
jest.mock('grammy', () => require('./telegram-sim').offlineGrammy());
jest.mock('@grammyjs/transformer-throttler', () => ({
  apiThrottler: () => (prev: any, method: any, payload: any, signal: any) => prev(method, payload, signal),
}));
jest.mock('../src/cache', () => {
  const { defaultLanguage } = jest.requireActual('../src/language');
  return {
    __esModule: true,
    default: {
      config: {
        staffchat_id: '-100', staffchat_type: 'telegram', parse_mode: 'HTML', language: defaultLanguage,
        categories: [], autoreply: [], autoreply_confirmation: false, show_auto_replied: true, anonymous_tickets: false,
        spam_time: 60000, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
const mockTickets: any[] = [];
jest.mock('../src/db', () => {
  // Answers like a real database: later, so that messages handled in parallel overlap
  const later = (value: () => unknown) => new Promise((resolve) => setTimeout(() => resolve(value()), 1));
  return {
    checkBan: jest.fn(), addIdAndName: jest.fn(), addTicketMessage: jest.fn(), recordAnalyticsEvent: jest.fn(),
    getTicketByInternalId: jest.fn(),
    getTicketById: jest.fn((id) => later(() => mockTickets.find((t) => t.ticketId === Number(id)) ?? null)),
    getTicketByUserId: jest.fn((id) => later(() => mockTickets.filter((t) => t.userid === String(id)).pop() ?? null)),
    add: jest.fn((id) => later(() => {
      mockTickets.push({ ticketId: mockTickets.length + 1, userid: String(id), messenger: 'telegram', status: 'open', name: 'x' });
    })),
  };
});

import cache from '../src/cache';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, calls, group, message, person, press, privateChat, receive } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const STAFF_CHAT = group(-100);
const BLOCKED = 'You are blocked due to spam.';
const LIMIT = 6; // The first message plus spam_cant_msg

const photo = (n: number, album?: string) => ({
  photo: [{ file_id: `photo-${n}`, file_unique_id: `u${n}`, width: 1, height: 1 }], media_group_id: album,
});
const photos = (count: number, album?: string) => Array.from({ length: count }, (_, i) => photo(i, album));
const writes = (user: any, contents: Record<string, unknown>[], chat: any = privateChat(user.id)) =>
  contents.map((content) => message(user, chat, content));

/** Sends updates like Telegram does: the next one arrives while the last is still being handled. */
async function burst(updates: Record<string, unknown>[]): Promise<ApiCall[]> {
  calls.length = 0;
  let id = 1e6;
  for (const update of updates) await bot.handleUpdate({ update_id: id++, ...update } as never);
  // Done once nothing was sent for a number of turns of the event loop. Turns rather than
  // time, because on a busy machine the handlers are slowed down just as much.
  for (let quiet = 0, seen = 0; quiet < 60; quiet++) {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (calls.length !== seen) quiet = 0;
    seen = calls.length;
  }
  return [...calls];
}
const inStaffChat = (sent: ApiCall[]) => sent.filter((c) => String(c.payload.chat_id) === '-100');
const headers = (sent: ApiCall[]) => inStaffChat(sent).map((c) => /#T0*(\d+) from \W*(\w+)/.exec(c.payload.caption ?? c.payload.text)?.slice(1).join(' '));
const notices = (sent: ApiCall[]) => sent.filter((c) => c.payload.text === BLOCKED).map((c) => String(c.payload.chat_id));

describe('spam limit', () => {
  beforeAll(() => TelegramAddon.getInstance().start());
  beforeEach(() => {
    mockTickets.length = 0;
    cache.ticketSent = {};
    cache.config.spam_time = 60000;
  });

  it('stops files over the limit and tells the sender once', async () => {
    const sent = await burst(writes(person(1001, 'Ann'), photos(12)));
    expect(inStaffChat(sent)).toHaveLength(LIMIT);
    expect(notices(sent)).toEqual(['1001']);
  });

  it('counts texts and files together', async () => {
    const texts = Array.from({ length: 4 }, (_, i) => ({ text: `text ${i}` }));
    const sent = await burst(writes(person(1002, 'Ben'), [...texts, ...photos(4)]));
    expect(inStaffChat(sent)).toHaveLength(LIMIT);
    expect(notices(sent)).toEqual(['1002']);
  });

  it('does not count the messages of one user against another', async () => {
    await burst(writes(person(1003, 'Cem'), photos(12)));
    const sent = await burst(writes(person(1004, 'Dan'), photos(LIMIT)));
    expect(headers(sent)).toEqual(Array(LIMIT).fill('2 Dan'));
    expect(notices(sent)).toEqual([]);
  });

  it('keeps texts of users who write at the same time apart', async () => {
    const users = [person(1005, 'Eva'), person(1006, 'Finn'), person(1007, 'Gil')];
    const sent = await burst([0, 1, 2].flatMap((n) => users.flatMap((user) => writes(user, [{ text: `${user.first_name} ${n}` }]))));
    const messages = inStaffChat(sent).map((c) => c.payload.text as string);
    expect(messages).toHaveLength(9);
    for (const user of users) {
      const { ticketId } = mockTickets.find((t) => t.userid === String(user.id));
      const own = messages.filter((text) => text.includes(`\n\n${user.first_name} `));
      expect(own).toHaveLength(3);
      for (const text of own) {
        expect(text).toContain(`#T${String(ticketId).padStart(6, '0')} from [${user.first_name}](tg://user?id=${user.id})`);
      }
    }
  });

  it('counts an album once and never cuts it', async () => {
    const user = person(1008, 'Hal');
    const sent = await burst(writes(user, [...photos(4), ...photos(10, 'album-1'), ...photos(3)]));
    // 4 photos, 1 album and 1 more photo
    expect(inStaffChat(sent)).toHaveLength(4 + 10 + 1);
    expect(notices(sent)).toEqual(['1008']);
  });

  it('stops a whole album over the limit with one notice', async () => {
    const user = person(1009, 'Ida');
    await burst(writes(user, photos(LIMIT)));
    const sent = await burst(writes(user, photos(10, 'album-2')));
    expect(inStaffChat(sent)).toEqual([]);
    expect(notices(sent)).toEqual(['1009']);
  });

  it('ends after spam_time, also when others wrote in the meantime', async () => {
    cache.config.spam_time = 200;
    const user = person(1010, 'Jon');
    await burst(writes(user, photos(8)));
    await burst(writes(person(1011, 'Kim'), photos(1)));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(inStaffChat(await burst(writes(user, photos(1))))).toHaveLength(1);
  });

  it('does not limit staff or an open private chat', async () => {
    mockTickets.push({ ticketId: 1, userid: '1012', messenger: 'telegram', status: 'open', name: 'Lea' });
    const staff = person(1013, 'Max');
    expect(notices(await burst(writes(staff, photos(9), STAFF_CHAT)))).toEqual([]);

    await receive(bot, press(person(1012, 'Lea'), privateChat(1012), '1013---Max---null---1'));
    const sent = await burst(writes(person(1012, 'Lea'), photos(9)));
    expect(sent.filter((c) => c.method === 'sendPhoto' && String(c.payload.chat_id) === '1013')).toHaveLength(9);
  });
});

describe('tickets of new users', () => {
  beforeEach(() => {
    mockTickets.length = 0;
    cache.ticketSent = {};
  });

  it('opens one ticket for an album', async () => {
    const sent = await burst(writes(person(1020, 'Nia'), photos(10, 'album-3')));
    expect(headers(sent)).toEqual(Array(10).fill('1 Nia'));
    expect(mockTickets).toHaveLength(1);
  });

  it('opens one ticket for a text and a photo sent together', async () => {
    await burst(writes(person(1021, 'Oli'), [{ text: 'look' }, photo(1)]));
    expect(mockTickets).toHaveLength(1);
  });
});
