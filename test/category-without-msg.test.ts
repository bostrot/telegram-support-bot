// Categories like those in config-sample.yaml, most of which have no `msg`, with the real grammY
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
          { name: 'Orders', group_id: '-200' },
          { name: 'Empty', msg: null, group_id: '-300' },
          { name: 'Devices', subgroups: [{ name: 'Phone', group_id: '-400' }] },
          { name: 'Other issues', msg: 'Please specify your order number', group_id: '-500' },
        ],
        autoreply: [], autoreply_confirmation: true, show_auto_replied: true, pass_start: false,
        spam_time: 60000, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, userId: '', staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
jest.mock('../src/db', () => ({
  checkBan: jest.fn(), addIdAndName: jest.fn(), add: jest.fn(), open: jest.fn((callback) => callback([])),
  getTicketById: jest.fn().mockResolvedValue({ ticketId: 5, userid: '77', name: 'Cara', messenger: 'telegram', status: 'open' }),
  findTicket: jest.fn().mockResolvedValue({ ticketId: 5, userid: '77', name: 'Cara', messenger: 'telegram', status: 'open' }),
  getTicketByUserId: jest.fn(async (id) => ({ ticketId: 5, userid: String(id), name: 'Cara', messenger: 'telegram', status: 'open' })),
  isNewTicket: jest.fn().mockResolvedValue(false), touch: jest.fn(), addTicketMessage: jest.fn(), setFirstResponseAt: jest.fn(), recordAnalyticsEvent: jest.fn(),
}));

import cache from '../src/cache';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, group, message, person, privateChat, receive } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const textsTo = (sent: ApiCall[], id: number | string) =>
  sent.filter((c) => String(c.payload.chat_id) === String(id)).map((c) => c.payload.text);

beforeAll(() => TelegramAddon.getInstance().start());
beforeEach(() => {
  cache.ticketSent = {};
});

describe('categories without msg', () => {
  it.each([
    [21, 'Orders', '-200'],
    [22, 'Empty', '-300'],
    [23, 'Devices: Phone', '-400'],
    [24, 'Other issues', '-500'],
  ])('delivers the texts of user %i after picking "%s"', async (id, category, categoryGroup) => {
    const user = person(id, 'Cara');
    const picked = textsTo(await receive(bot, message(user, privateChat(id), { text: category })), id);
    expect(picked).toHaveLength(1);
    expect(picked[0]).toBeTruthy();

    for (const text of ['first question', 'second question']) {
      const sent = await receive(bot, message(user, privateChat(id), { text }));
      expect(textsTo(sent, '-100')).toEqual([expect.stringContaining(text)]);
      expect(textsTo(sent, categoryGroup)).toEqual([expect.stringContaining(text)]);
    }
  });

  it('shows the categories to a user who writes before picking one', async () => {
    const sent = await receive(bot, message(person(31, 'Dan'), privateChat(31), { text: 'hello' }));
    expect(sent.map((c) => [c.payload.text, c.payload.reply_markup.keyboard.length])).toEqual([['Services', 4]]);
  });

  it('delivers staff replies', async () => {
    const staffChat = group(-100);
    const sent = await receive(bot, message(person(11, 'Ann'), staffChat, {
      text: 'our answer',
      reply_to_message: { message_id: 3, date: 1, chat: staffChat, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: 'Ticket #T000005 from Cara Language: en' },
    }));
    expect(textsTo(sent, 77)).toEqual([expect.stringContaining('our answer')]);
  });

  it('answers /links', async () => {
    const entities = [{ type: 'bot_command', offset: 0, length: 6 }];
    const sent = await receive(bot, message(person(32, 'Eva'), privateChat(32), { text: '/links', entities }));
    expect(textsTo(sent, 32)).toEqual([expect.stringContaining('Phone')]);
  });
});
