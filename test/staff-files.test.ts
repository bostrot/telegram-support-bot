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
  checkBan: jest.fn(), addIdAndName: jest.fn(), touch: jest.fn(), addTicketMessage: jest.fn(), recordAnalyticsEvent: jest.fn(),
  isNewTicket: jest.fn().mockResolvedValue(false), setFirstResponseAt: jest.fn(),
  addInternalNote: jest.fn(), addPrivateStaff: jest.fn().mockResolvedValue(undefined), getTicketByInternalId: jest.fn().mockResolvedValue(null),
  findTicket: jest.fn(async (id) => mockTickets.find((t) => t.ticketId === id) ?? null),
  getTicketByUserId: jest.fn(async (id, category) =>
    mockTickets.find((t) => t.userid === String(id) && t.category === (category || null)) ?? null),
  add: jest.fn(async (id, status, category) => {
    mockTickets.push({ ticketId: 50 + mockTickets.length, userid: String(id), messenger: 'telegram', status, category });
  }),
}));

import cache from '../src/cache';
import * as db from '../src/db';
import { timing } from '../src/album';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, calls, group, message, person, privateChat, receive, unreachable } from './telegram-sim';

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
const NOTES = [
  ['!note known problem', 'known problem'], ['!internal known problem', 'known problem'],
  ['!Note known problem', 'known problem'], ['!INTERNAL known problem', 'known problem'],
  ['!note\nknown\nproblem', 'known\nproblem'], ['!note\tknown problem', 'known problem'],
  ['!note\u00a0known problem', 'known problem'], ['!note', ''], ['!Internal', ''], ['!note \n', ''],
  ['!note: known problem', 'known problem'], ['!Note:known problem', 'known problem'], ['!note, known problem', 'known problem'],
  ['!internal: known problem', 'known problem'], ['!note:', ''],
];
const HEADER = 'Ticket #T000005 from Cara Language: en';
const replyTo = (chat: any, original: Record<string, unknown>) => ({
  reply_to_message: { message_id: 3, date: 1, chat, from: { id: 1, is_bot: true, first_name: 'Bot' }, ...original },
});
const to = (sent: ApiCall[], id: number) => sent.filter((c) => String(c.payload.chat_id) === String(id));
const texts = (sent: ApiCall[], id: number) => to(sent, id).map((c) => c.payload.text).filter(Boolean);

/** Feeds the files of an album to the bot and waits until it has decided about them. */
async function receiveAlbum(updates: Record<string, unknown>[]): Promise<ApiCall[]> {
  const sent: ApiCall[] = [];
  for (const update of updates) sent.push(...await receive(bot, update));
  calls.length = 0;
  await new Promise((resolve) => setTimeout(resolve, timing.albumWait + 30));
  return [...sent, ...calls];
}

beforeAll(() => {
  timing.albumWait = 60;
  TelegramAddon.getInstance().start();
});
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

  it.each(NOTES)('keeps a file with the caption %j away from the user', async (caption, note) => {
    const sent = await receive(bot, message(ann, chat, { ...PHOTO, caption, ...replyTo(chat, { text: HEADER }) }));
    expect(to(sent, 77)).toEqual([]);
    expect((db.addInternalNote as jest.Mock).mock.calls).toEqual(note ? [[5, '11', note]] : []);
    expect(texts(sent, note ? -100 : chatId)).toEqual([expect.stringContaining(note || 'The note is empty')]);
  });

  it.each(NOTES)('keeps the text %j away from the user', async (text, note) => {
    const sent = await receive(bot, message(ann, chat, { text, ...replyTo(chat, { text: HEADER }) }));
    expect(to(sent, 77)).toEqual([]);
    expect((db.addInternalNote as jest.Mock).mock.calls).toEqual(note ? [[5, '11', note]] : []);
  });

  it.each(['!notes are here', 'see !note', '!noted', '!notes: see below'])('sends %j, which is no note', async (text) => {
    const sent = await receive(bot, message(ann, chat, { ...PHOTO, caption: text, ...replyTo(chat, { text: HEADER }) }));
    expect(to(sent, 77).map((c) => c.payload.caption)).toEqual([text]);
  });

  const album = (id: string, captions: (string | undefined)[]) => captions.map((caption, i) => message(ann, chat, {
    photo: [file(`${id}-${i}`)], caption, media_group_id: `${id}${chatId}`, ...replyTo(chat, { text: HEADER }),
  }));

  it.each([0, 1, 2])('keeps a whole album away from the user when file %i has the note', async (position) => {
    const captions = [0, 1, 2].map((i) => i === position ? '!Note\nknown problem' : undefined);
    expect(to(await receiveAlbum(album(`note${position}`, captions)), 77)).toEqual([]);
    expect((db.addInternalNote as jest.Mock).mock.calls).toEqual([[5, '11', 'known problem']]);
    // A file that comes later
    expect(to(await receiveAlbum(album(`note${position}`, [undefined])), 77)).toEqual([]);
  });

  it('stores a note once when every file has it, as on Signal', async () => {
    await receiveAlbum(album('same', ['!note x', '!note x', '!note x']));
    expect((db.addInternalNote as jest.Mock).mock.calls).toEqual([[5, '11', 'x']]);
  });

  it('sends any other album in its order, with one confirmation', async () => {
    const sent = await receiveAlbum(album('plain', ['look', undefined, undefined]));
    expect(to(sent, 77).map((c) => [c.payload.photo, c.payload.caption])).toEqual([['plain-0', 'look'], ['plain-1', ''], ['plain-2', '']]);
    expect(texts(sent, chatId)).toEqual(['File sent to user Cara']);
  });

  it('starts the spam limit of the user anew', async () => {
    cache.ticketSent = { 77: 9, 11: 9, 5: 9 };
    await receive(bot, message(ann, chat, { ...PHOTO, ...replyTo(chat, { text: HEADER }) }));
    expect(cache.ticketSent).toEqual({ 11: 9, 5: 9 });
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

  it.each(['!note my order is late', '!note: my order is late', '!internal: help'])('treats the text %j of a user like any other', async (text) => {
    await pick('Orders');
    const sent = [...await receive(bot, message(dan, chat, { text })), ...await receive(bot, message(dan, chat, { ...PHOTO, caption: text }))];
    for (const id of [-100, -200]) expect(to(sent, id).filter((c) => (c.payload.text ?? c.payload.caption).includes(text))).toHaveLength(2);
    expect(db.addInternalNote).not.toHaveBeenCalled();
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
