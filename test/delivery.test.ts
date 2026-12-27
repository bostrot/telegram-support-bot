// Big files, long captions and messages that cannot be delivered, with the real grammY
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
        staffchat_id: '-100', staffchat_type: 'telegram', parse_mode: 'HTML', forward_stickers: true,
        language: { ...defaultLanguage, confirmationMessage: 'Thank you' },
        categories: [], autoreply: [], show_auto_replied: true, autoreply_confirmation: true,
        spam_time: 60000, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
jest.mock('../src/db', () => {
  const ticket = (id: unknown) => ({ ticketId: 5, userid: String(id), name: 'Cara', messenger: 'telegram', status: 'open' });
  return {
    checkBan: jest.fn(), addIdAndName: jest.fn(), addTicketMessage: jest.fn(), recordAnalyticsEvent: jest.fn(), setFirstResponseAt: jest.fn(),
    isNewTicket: jest.fn().mockResolvedValue(false),
    findTicket: jest.fn(async () => ticket(77)), getTicketByUserId: jest.fn(async (id) => ticket(id)),
  };
});

import cache from '../src/cache';
import * as log from '../src/logger';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, group, message, person, privateChat, receive, unreachable } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const STAFF_CHAT = group(-100);
const HEADER = 'Ticket #T000005 from Cara Language: en';
const NOT_DELIVERED = 'Your message could not be delivered. Please try again later.';
let cara: any;
let nextUser = 200;
const file = (id: string) => ({ file_id: id, file_unique_id: `u-${id}`, width: 1, height: 1, length: 1, duration: 1 });
const FILES: [string, Record<string, unknown>][] = [
  // Telegram offers a photo in several sizes, the largest one last
  ['photo', { photo: [file('small'), file('big-1')] }],
  ['video', { video: file('big-1') }],
  ['document', { document: file('big-1') }],
  ['voice', { voice: file('big-1') }],
  ['audio', { audio: file('big-1') }],
  ['sticker', { sticker: file('big-1') }],
  ['video_note', { video_note: file('big-1') }],
];
const PHOTO = { photo: [file('p')] };
const words = (length: number) => 'word 😀 '.repeat(length / 8).slice(0, length - 4) + 'LAST';
const to = (sent: ApiCall[], id: number) => sent.filter((c) => String(c.payload.chat_id) === String(id));
const texts = (sent: ApiCall[], id: number) => to(sent, id).map((c) => c.payload.text).filter(Boolean);
const fromUser = (content: Record<string, unknown>) => receive(bot, message(cara, privateChat(cara.id), content));

beforeAll(() => {
  TelegramAddon.getInstance().start();
  // Limits of Telegram; files whose id starts with "big" are over 20 MB
  bot.api.config.use(async (prev, method, payload: any, signal) => {
    let refused = '';
    if (payload.caption?.length > 1024) refused = 'message caption is too long';
    if (payload.text?.length > 4096) refused = 'message is too long';
    if (method === 'getFile' && payload.file_id.startsWith('big')) refused = 'file is too big';
    return refused ? { ok: false, error_code: 400, description: `Bad Request: ${refused}` } : prev(method, payload, signal);
  });
});
beforeEach(() => {
  jest.clearAllMocks();
  unreachable.clear();
  cache.ticketSent = {};
  cache.config.categories = [];
  // The confirmation for texts is sent once a day per user
  cara = person(++nextUser, 'Cara');
});

describe('files over 20 MB', () => {
  it.each(FILES)('forwards a %s', async (type, content) => {
    const sent = await fromUser(content);
    const [forwarded] = to(sent, -100);
    expect(forwarded.payload[type]).toBe('big-1');
    expect(texts(sent, cara.id)).toEqual(['Thank you']);
  });
});

describe('long captions', () => {
  it('leaves a caption that fits on the file', async () => {
    const caption = words(900);
    const sent = to(await fromUser({ ...PHOTO, caption }), -100);
    expect(sent.map((c) => c.payload.caption)).toEqual([`${HEADER}\n\n\n${caption}`]);
  });

  it.each([1000, 1024, 4096])('sends a caption of %i characters after the file, with the header on every part', async (length) => {
    const caption = words(length);
    const sent = await fromUser({ ...PHOTO, caption });
    const [photo, ...parts] = to(sent, -100);
    expect(photo.payload.caption).toBe(HEADER);
    expect(parts.length).toBe(length === 4096 ? 2 : 1);
    for (const part of parts) expect(part.payload.text.startsWith(`${HEADER}\n\n`)).toBe(true);
    expect(parts.map((c) => c.payload.text.slice(HEADER.length + 2)).join('')).toBe(caption);
    expect(texts(sent, cara.id)).toEqual(['Thank you']);
  });

  it('sends a long caption of staff to the user without a header', async () => {
    const caption = words(2000);
    const sent = to(await receive(bot, message(person(11, 'Ann'), STAFF_CHAT, {
      ...PHOTO, caption,
      reply_to_message: { message_id: 3, date: 1, chat: STAFF_CHAT, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: HEADER },
    })), 77);
    expect(sent.map((c) => c.payload.caption ?? c.payload.text)).toEqual(['', caption]);
  });
});

describe('when staff cannot be reached', () => {
  it.each([...FILES, ['text', { text: 'help' }] as [string, Record<string, unknown>]])('tells the sender of a %s instead of thanking them', async (_type, content) => {
    unreachable.add('-100');
    expect(texts(await fromUser(content), cara.id)).toEqual([NOT_DELIVERED]);
  });

  it('tells the sender of every further text', async () => {
    await fromUser({ text: 'first' });
    unreachable.add('-100');
    expect(texts(await fromUser({ text: 'second' }), cara.id)).toEqual([NOT_DELIVERED]);
  });

  it('thanks the user once it works again', async () => {
    unreachable.add('-100');
    await fromUser({ text: 'first' });
    unreachable.clear();
    cache.ticketSent = {};
    expect(texts(await fromUser({ text: 'second' }), cara.id)).toEqual(['Thank you\n']);
  });
});

it('logs neither texts nor names, user names or ids', async () => {
  cara.username = 'cara_private';
  await fromUser({ text: 'my secret question' });
  await receive(bot, message({ ...person(4711, 'Ann'), username: 'ann_private' }, STAFF_CHAT, {
    text: 'my secret answer',
    reply_to_message: { message_id: 3, date: 1, chat: STAFF_CHAT, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: HEADER },
  }));
  const logged = JSON.stringify((log.info as jest.Mock).mock.calls);
  expect(logged).toContain('#T5');
  for (const word of ['secret', 'Cara', '_private', String(cara.id), '4711', '"77"']) expect(logged).not.toContain(word);
});
