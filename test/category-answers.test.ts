// Staff answer tickets of a category, in the staff chat and in the category group, with the real grammY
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
        categories: [
          { name: 'Orders', msg: 'Hi', group_id: '-200' },
          { name: 'Devices', msg: 'Hi', subgroups: [{ name: 'Phone', group_id: '-300' }] },
          { name: 'Repairs', msg: 'Hi', group_id: -400 },
        ],
        spam_time: 1, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, userId: '', staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
// The real queries of src/db.ts, answered by a list instead of MongoDB
const mockTicket = { ticketId: 7, userid: '77', name: 'Cara', messenger: 'telegram', status: 'open', category: 'Orders' };
jest.mock('../src/db', () => ({
  checkBan: jest.fn(), add: jest.fn(), open: jest.fn().mockResolvedValue([]), addTicketMessage: jest.fn(),
  setFirstResponseAt: jest.fn(), recordAnalyticsEvent: jest.fn(), getTicketByInternalId: jest.fn().mockResolvedValue(null),
  findTicket: jest.fn(async (id) => id === mockTicket.ticketId ? mockTicket : null),
  getTicketById: jest.fn(async (id, category) =>
    Number(id) === mockTicket.ticketId && (category || null) === mockTicket.category ? mockTicket : null),
  getTicketByUserId: jest.fn().mockResolvedValue(null),
}));

import * as db from '../src/db';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, group, message, person, receive } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const ann = person(11, 'Ann');
const textsTo = (sent: ApiCall[], id: number) => sent.filter((c) => String(c.payload.chat_id) === String(id)).map((c) => c.payload.text);
const reply = (chat: any, content: Record<string, unknown>, ticket = '#T000007') => message(ann, chat, {
  ...content,
  reply_to_message: { message_id: 3, date: 1, chat, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: `Ticket ${ticket} from Cara Language: en\n\nhello` },
});
const command = (text: string) => ({ text, entities: [{ type: 'bot_command', offset: 0, length: text.length }] });

beforeAll(() => TelegramAddon.getInstance().start());

describe.each([
  ['staff chat', -100],
  ['group of a category', -200],
  ['group of a sub-category', -300],
  ['group with an unquoted id', -400],
])('in the %s', (_name, chatId) => {
  const chat = group(chatId);

  it('answers a ticket of a category', async () => {
    const sent = await receive(bot, reply(chat, { text: 'our answer' }));
    expect(textsTo(sent, 77)).toEqual([expect.stringContaining('our answer')]);
    expect(textsTo(sent, chatId)).toEqual(['Message sent! Cara']);
  });

  it('closes a ticket of a category', async () => {
    const sent = await receive(bot, reply(chat, command('/close')));
    expect(db.add).toHaveBeenLastCalledWith('77', 'closed', 'Orders', 'telegram');
    expect(textsTo(sent, chatId)).toEqual(['Ticket #T000007 Closed']);
  });

  it('still reports an unknown ticket', async () => {
    const sent = await receive(bot, reply(chat, { text: 'our answer' }, '#T000008'));
    expect(textsTo(sent, chatId)).toEqual(['This ticket is closed. Please open a new one.']);
  });
});

it.each([[-200, 'Orders'], [-300, 'Phone'], [-400, 'Repairs']])('lists the open tickets of the group %i', async (chatId, name) => {
  await receive(bot, message(ann, group(chatId), command('/open')));
  expect(db.open).toHaveBeenLastCalledWith([name]);
});

it('gives no staff rights in other groups', async () => {
  const sent = await receive(bot, reply(group(-900), { text: 'our answer' }));
  expect(textsTo(sent, 77)).toEqual([]);
});
