// Files between staff and users, with the real grammY: answers, notes and category groups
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
        language: { ...defaultLanguage, file_sent: 'File sent to user', confirmationMessage: 'Thank you' },
        categories: [{ name: 'Orders', msg: 'Hi', group_id: '-200' }, { name: 'Main', msg: 'Hi', group_id: -100 }],
        allow_private: false, autoreply_confirmation: true,
        spam_time: 1, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
const mockTickets: any[] = [];
jest.mock('../src/db', () => ({
  checkBan: jest.fn(), addIdAndName: jest.fn(), addTicketMessage: jest.fn(), recordAnalyticsEvent: jest.fn(),
  isNewTicket: jest.fn().mockResolvedValue(false), setFirstResponseAt: jest.fn(),
  addInternalNote: jest.fn(), getTicketByInternalId: jest.fn().mockResolvedValue(null),
  findTicket: jest.fn(async (id) => mockTickets.find((t) => t.ticketId === id) ?? null),
  getTicketByUserId: jest.fn(async (id, category) =>
    mockTickets.find((t) => t.userid === String(id) && t.category === (category || null)) ?? null),
  add: jest.fn(async (id, status, category) => {
    mockTickets.push({ ticketId: 50 + mockTickets.length, userid: String(id), messenger: 'telegram', status, category });
  }),
}));

import cache from '../src/cache';
import * as db from '../src/db';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, group, message, person, privateChat, receive, unreachable } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const ann = person(11, 'Ann');
const cara = person(77, 'Cara');
const file = (id: string) => ({ file_id: id, file_unique_id: `u-${id}`, width: 1, height: 1, length: 1, duration: 1 });
const FILES: [string, string, Record<string, unknown>][] = [
  ['photo', 'sendPhoto', { photo: [file('f')] }],
  ['video', 'sendVideo', { video: file('f') }],
  ['document', 'sendDocument', { document: file('f') }],
  ['voice', 'sendVoice', { voice: file('f') }],
  ['audio', 'sendAudio', { audio: file('f') }],
  ['sticker', 'sendSticker', { sticker: file('f') }],
  ['video_note', 'sendVideoNote', { video_note: file('f') }],
];
const PHOTO = FILES[0][2];
const HEADER = 'Ticket #T000005 from Cara Language: en';
const replyTo = (chat: any, original: Record<string, unknown>) => ({
  reply_to_message: { message_id: 3, date: 1, chat, from: { id: 1, is_bot: true, first_name: 'Bot' }, ...original },
});
const to = (sent: ApiCall[], id: number) => sent.filter((c) => String(c.payload.chat_id) === String(id));
const texts = (sent: ApiCall[], id: number) => to(sent, id).map((c) => c.payload.text).filter(Boolean);

beforeAll(() => TelegramAddon.getInstance().start());
beforeEach(() => {
  jest.clearAllMocks();
  unreachable.clear();
  cache.config.allow_private = false;
  cache.ticketSent = {};
  mockTickets.length = 0;
  mockTickets.push({ ticketId: 5, userid: '77', name: 'Cara', messenger: 'telegram', status: 'open', category: 'Orders' });
});

describe.each([['staff chat', -100], ['category group', -200]])('staff files in the %s', (_name, chatId) => {
  const chat = group(chatId);

  it.each(FILES)('sends a %s to the user whose ticket it answers', async (_type, method, content) => {
    const sent = await receive(bot, message(ann, chat, { ...content, ...replyTo(chat, { text: `${HEADER}\n\nhello` }) }));
    expect(to(sent, 77).map((c) => c.method)).toEqual([method]);
    expect(to(sent, 11)).toEqual([]);
    expect(texts(sent, chatId)).toEqual(['File sent to user Cara']);
  });

  it('takes the file of a ticket as the message to answer, and keeps the caption', async () => {
    const sent = await receive(bot, message(ann, chat, { ...PHOTO, caption: 'press here', ...replyTo(chat, { photo: [file('p')], caption: HEADER }) }));
    expect(to(sent, 77).map((c) => c.payload.caption)).toEqual(['press here']);
  });

  it('sends a file that answers nothing to nobody', async () => {
    const sent = await receive(bot, message(ann, chat, { ...PHOTO, caption: 'team lunch' }));
    expect(sent.filter((c) => c.method !== 'getFile')).toEqual([]);
    expect(db.add).not.toHaveBeenCalled();
  });

  it('sends a file for an unknown ticket to nobody and says so', async () => {
    const sent = await receive(bot, message(ann, chat, { ...PHOTO, ...replyTo(chat, { text: 'lunch?' }) }));
    expect(sent.filter((c) => c.method === 'sendPhoto')).toEqual([]);
    expect(texts(sent, chatId)).toEqual(['This ticket is closed. Please open a new one.']);
    expect(db.add).not.toHaveBeenCalled();
  });

  it('keeps an internal note with a file away from the user', async () => {
    const sent = await receive(bot, message(ann, chat, { ...PHOTO, caption: '!note known problem', ...replyTo(chat, { text: HEADER }) }));
    expect(to(sent, 77)).toEqual([]);
    expect(db.addInternalNote).toHaveBeenCalledWith(5, '11', 'known problem');
  });

  it('keeps a whole album away from the user when its caption is an internal note', async () => {
    const album = { ...PHOTO, media_group_id: `note-${chatId}`, ...replyTo(chat, { text: HEADER }) };
    for (const content of [{ ...album, caption: '!note known problem' }, album, album]) {
      expect(to(await receive(bot, message(ann, chat, content)), 77)).toEqual([]);
    }
    expect(db.addInternalNote).toHaveBeenCalledTimes(1);
    expect(to(await receive(bot, message(ann, chat, { ...album, media_group_id: 'other' })), 77)).toHaveLength(1);
  });

  it('does not claim success when the user cannot be reached', async () => {
    unreachable.add('77');
    const sent = await receive(bot, message(ann, chat, { ...PHOTO, ...replyTo(chat, { text: HEADER }) }));
    expect(texts(sent, chatId)).toEqual(['The file could not be sent to the user.']);
  });
});

describe('files of a user who picked a category', () => {
  const chat = privateChat(78);
  const dan = person(78, 'Dan');
  const pick = (name: string) => receive(bot, message(dan, chat, { text: name }));

  it.each(FILES)('sends a %s as the first message to the staff chat and the category group', async (_type, method, content) => {
    await pick('Orders');
    const sent = await receive(bot, message(dan, chat, content));
    expect(db.add).toHaveBeenCalledWith('78', 'open', 'Orders', 'telegram');
    for (const id of [-100, -200]) {
      expect(to(sent, id).filter((c) => c.method === method)).toHaveLength(1);
      // Stickers and round videos have the header in a text of their own
      expect(to(sent, id).map((c) => c.payload.caption ?? c.payload.text ?? '').join('')).toContain('Ticket #T000051 from Dan');
    }
    expect(texts(sent, 78)).toEqual(['Thank you']);
  });

  it.each([[true, 1], [false, 0]])('offers a private reply in the group only with allow_private (%s)', async (allowed, buttons) => {
    cache.config.allow_private = allowed;
    await pick('Orders');
    const sent = await receive(bot, message(dan, chat, PHOTO));
    expect((to(sent, -200)[0].payload.reply_markup.inline_keyboard ?? []).length).toBe(buttons);
  });

  it('sends the file once when the category group is the staff chat', async () => {
    await pick('Main');
    expect(to(await receive(bot, message(dan, chat, PHOTO)), -100)).toHaveLength(1);
  });
});

it('says when a file in an open private chat did not reach the user', async () => {
  const { callback_query: press } = { callback_query: { id: '1', chat_instance: '1', from: ann, data: '77---Cara---Orders---5', message: { message_id: 5, date: 1, chat: group(-200) } } };
  await receive(bot, { callback_query: press });
  expect(texts(await receive(bot, message(ann, privateChat(11), PHOTO)), 11)).toEqual(['File sent to user Cara']);
  unreachable.add('77');
  expect(texts(await receive(bot, message(ann, privateChat(11), PHOTO)), 11)).toEqual(['The file could not be sent to the user.']);
});
