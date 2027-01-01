// Texts outside business hours, with the real grammY and one open ticket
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
        staffchat_id: '-100', staffchat_type: 'telegram', parse_mode: 'HTML', language: { ...defaultLanguage },
        categories: [], autoreply: [{ question: 'price', answer: 'It is free.' }], autoreply_confirmation: true,
        show_auto_replied: true, show_user_ticket: true, spam_time: 60000, spam_cant_msg: 5,
        user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [], web_chat: {},
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
jest.mock('../src/webhooks', () => ({ webhooks: { ticketCreated: jest.fn().mockResolvedValue(undefined) } }));
jest.mock('../src/db', () => {
  const ticketOf = async (id: unknown) => ({ ticketId: 7, userid: String(id), messenger: 'telegram', status: 'open' });
  return {
    checkBan: jest.fn(), addIdAndName: jest.fn(), touch: jest.fn(), add: jest.fn(),
    addTicketMessage: jest.fn().mockResolvedValue(undefined), recordAnalyticsEvent: jest.fn().mockResolvedValue(undefined),
    isNewTicket: jest.fn().mockResolvedValue(true), getTicketByUserId: jest.fn(ticketOf),
  };
});

import cache from '../src/cache';
import { resetSpamLimit } from '../src/spam';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, message, person, privateChat, receive, unreachable } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const HOUR = 3600000;
const NIGHT = Date.UTC(2026, 0, 5, 22);
const DAY = Date.UTC(2026, 0, 6, 10);
const NOTICE = 'Our support hours are from 09:00 to 17:00.';
const CONFIRMATION = cache.config.language.confirmationMessage;

let user: any;
let nextUser = 500;
const says = (text: string) => receive(bot, message(user, privateChat(user.id), { text }));
const textsTo = (sent: ApiCall[], chat: number) =>
  sent.filter((c) => c.method === 'sendMessage' && String(c.payload.chat_id) === String(chat)).map((c) => c.payload.text);
const toStaff = (sent: ApiCall[]) => textsTo(sent, -100);
const toUser = (sent: ApiCall[]) => textsTo(sent, user.id);
const at = (time: number) => jest.spyOn(Date, 'now').mockReturnValue(time);

/** The clock of the business hours check, which reads `new Date()`. */
function clock(time: number): void {
  at(time);
  jest.spyOn(Date.prototype, 'toLocaleString').mockReturnValue(
    `1/5/2026, ${new Date(time).getUTCHours()}:00:00`);
}

describe('business hours', () => {
  beforeAll(() => TelegramAddon.getInstance().start());
  beforeEach(() => {
    user = person(nextUser++, 'Ann');
    cache.config.web_chat = {
      business_hours: { enabled: true, start: '09:00', end: '17:00', timezone: 'UTC' },
    } as any;
    clock(NIGHT);
  });
  afterEach(() => {
    resetSpamLimit(user.id);
    unreachable.clear();
    jest.restoreAllMocks();
  });

  const forward = () => { cache.config.web_chat.business_hours!.forward_messages = true; };

  it('tells the user the configured hours and by default keeps the text from staff', async () => {
    const sent = await says('My order is broken');
    expect(toUser(sent)).toEqual([NOTICE]);
    expect(toStaff(sent)).toEqual([]);
  });

  it('uses offline_message when it is set', async () => {
    cache.config.web_chat.business_hours!.offline_message = 'Back at {start}!';
    expect(toUser(await says('Hello'))).toEqual(['Back at 09:00!']);
  });

  it('forwards the text with forward_messages and sends the notice instead of the confirmation', async () => {
    forward();
    const sent = await says('My order is broken');
    expect(toStaff(sent)).toEqual([expect.stringContaining('My order is broken')]);
    expect(toUser(sent)).toEqual([expect.stringContaining(NOTICE)]);
    expect(toUser(sent)[0]).toContain('#T000007');
    expect(toUser(sent)[0]).not.toContain(CONFIRMATION);
  });

  it('sends the notice once per night, but forwards every text', async () => {
    forward();
    await says('First');
    const second = await says('Second');
    expect(toStaff(second)).toHaveLength(1);
    expect(toUser(second)).toEqual([]);

    clock(NIGHT + 24 * HOUR);
    expect(toUser(await says('Next night'))).toEqual([expect.stringContaining(NOTICE)]);
  });

  it('sends the notice when the conversation started before closing time', async () => {
    forward();
    clock(DAY);
    expect(toUser(await says('During the day'))).toEqual([expect.stringContaining(CONFIRMATION)]);
    clock(DAY + 8 * HOUR);
    expect(toUser(await says('After closing'))).toEqual([expect.stringContaining(NOTICE)]);
  });

  it('answers with an auto-reply instead of the notice', async () => {
    forward();
    const sent = await says('What is the price?');
    expect(toUser(sent)).toEqual([expect.stringContaining('It is free.')]);
  });

  it('does not promise an answer when the text did not reach staff', async () => {
    forward();
    unreachable.add('-100');
    expect(toUser(await says('Hello'))).toEqual([cache.config.language.notDelivered]);
  });
});
