// Staff commands sent as a reply to a ticket that is a photo or file, with the real grammY.
// Telegram puts the ticket header of such a message into `caption`; `text` is missing.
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
        categories: [], spam_time: 1, spam_cant_msg: 5, user_commands: [], start_keyboard: [], staff_roles: [],
        canned_responses: [{ key: 'shipping', text: 'It takes 3 days' }],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, userId: '', staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
const mockTickets = [
  { ticketId: 7, userid: '77', name: 'Cara', category: null, messenger: 'telegram', status: 'open' },
  { ticketId: 8, userid: 'SIGNAL78', name: 'Dora', category: null, messenger: 'signal', status: 'closed' },
];
jest.mock('../src/db', () => ({
  checkBan: jest.fn(), add: jest.fn(), ban: jest.fn(), reopen: jest.fn(), touch: jest.fn(), addTicketMessage: jest.fn(),
  setFirstResponseAt: jest.fn(), recordAnalyticsEvent: jest.fn(), getTicketByInternalId: jest.fn().mockResolvedValue(null),
  findTicket: jest.fn(async (id) => mockTickets.find((ticket) => ticket.ticketId === Number(id)) ?? null),
  getTicketByUserId: jest.fn().mockResolvedValue(null),
}));

import * as db from '../src/db';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, group, message, person, receive } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const chat = group(-100);
const ann = person(11, 'Ann');
const textsTo = (sent: ApiCall[], id: number) => sent.filter((c) => String(c.payload.chat_id) === String(id)).map((c) => c.payload.text);
const command = (text: string) => ({ text, entities: [{ type: 'bot_command', offset: 0, length: text.length }] });
const header = (ticket: number) => `Ticket #T00000${ticket} from Cara Language: en`;
const replyTo = (content: Record<string, unknown>, text: string) => message(ann, chat, {
  ...command(text),
  reply_to_message: { message_id: 3, date: 1, chat, from: { id: 1, is_bot: true, first_name: 'Bot' }, ...content },
});
const photo = (ticket: number) => ({ photo: [{ file_id: 'x', file_unique_id: 'x', width: 1, height: 1 }], caption: header(ticket) });

beforeAll(() => TelegramAddon.getInstance().start());
beforeEach(() => jest.clearAllMocks());

describe('as a reply to a ticket with a photo', () => {
  it('/ban blocks the user', async () => {
    const sent = await receive(bot, replyTo(photo(7), '/ban'));
    expect(db.ban).toHaveBeenCalledWith(7);
    expect(textsTo(sent, -100)).toEqual(['User with ticket #T000007 Banned']);
  });

  it('/unban lifts the ban', async () => {
    const sent = await receive(bot, replyTo(photo(7), '/unban'));
    expect(db.add).toHaveBeenCalledWith('77', 'closed', '', 'telegram');
    expect(textsTo(sent, -100)).toEqual(['User with ticket #T000007 unbanned']);
  });

  it('/reopen opens the ticket again', async () => {
    const sent = await receive(bot, replyTo(photo(7), '/reopen'));
    expect(db.reopen).toHaveBeenCalledWith('77', '', 'telegram');
    expect(textsTo(sent, -100)).toEqual(['User with ticket #T000007 Ticket reopened!']);
  });

  it('a canned response goes to the user', async () => {
    const sent = await receive(bot, replyTo(photo(7), '/shipping'));
    expect(textsTo(sent, 77)).toEqual([expect.stringContaining('It takes 3 days')]);
    expect(textsTo(sent, -100)).toEqual(['Message sent! Cara']);
  });
});

it('/reopen finds the ticket of a user of another messenger', async () => {
  await receive(bot, replyTo({ text: `${header(8)}\n\nhello` }, '/reopen'));
  expect(db.reopen).toHaveBeenCalledWith('SIGNAL78', '', 'signal');
});

it.each(['ban', 'unban', 'reopen', 'close'])('/%s without a reply says what to do', async (name) => {
  const sent = await receive(bot, message(ann, chat, command(`/${name}`)));
  expect(textsTo(sent, -100)).toEqual([`Reply to a ticket message with /${name}.`]);
  expect(db.ban).not.toHaveBeenCalled();
  expect(db.add).not.toHaveBeenCalled();
  expect(db.reopen).not.toHaveBeenCalled();
});
