// What counts as activity for auto_close_after_days, with the real grammY and made-up updates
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
        staffchat_id: '-100', staffchat_type: 'telegram', parse_mode: 'HTML', language: defaultLanguage, categories: [],
        allow_private: true, autoreply_confirmation: false, forward_edited_messages: true, llm_memory_depth: 0,
        autoreply: [{ question: 'price', answer: 'Ten euros' }], auto_close_after_days: 7,
        spam_time: 1, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
const mockTicket = { ticketId: 5, userid: '77', name: 'Cara', messenger: 'telegram', status: 'open', category: null as null, private_staff: ['11'] };
jest.mock('../src/db', () => ({
  checkBan: jest.fn(), addIdAndName: jest.fn(), isNewTicket: jest.fn().mockResolvedValue(false), setFirstResponseAt: jest.fn(),
  recordAnalyticsEvent: jest.fn(), addPrivateStaff: jest.fn().mockResolvedValue(undefined), add: jest.fn(), setClosedAt: jest.fn(),
  findTicket: jest.fn(async () => mockTicket), getTicketByUserId: jest.fn(async () => mockTicket),
  // The real ones call touch themselves, see memory.test.ts
  touch: jest.fn(), addTicketMessage: jest.fn(), addAlbumMessage: jest.fn(), addInternalNote: jest.fn(),
  Supportee: { find: jest.fn(async () => [mockTicket]) }, getLastActivity: jest.fn(),
}));

import cache from '../src/cache';
import * as db from '../src/db';
import * as workflows from '../src/workflows';
import TelegramAddon from '../src/addons/telegram';
import { group, members, message, person, press, privateChat, receive, unreachable } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const STAFF_CHAT = group(-100);
const ann = person(11, 'Ann');
const cara = person(77, 'Cara');
const PHOTO = { photo: [{ file_id: 'p', file_unique_id: 'p', width: 1, height: 1 }] };
const ANSWER = {
  reply_to_message: { message_id: 3, date: 1, chat: STAFF_CHAT, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: 'Ticket #T000005 from Cara Language: en' },
};
const fromCara = (content: Record<string, unknown>) => message(cara, privateChat(77), content);
const fromAnn = (content: Record<string, unknown>) => message(ann, privateChat(11), content);
/** The tickets noted as active. */
const active = () => [db.touch, db.addTicketMessage, db.addAlbumMessage, db.addInternalNote]
  .flatMap((noted) => (noted as jest.Mock).mock.calls.map(([ticketId]) => ticketId));

beforeAll(() => TelegramAddon.getInstance().start());
beforeEach(() => {
  members.add('-100:11');
  jest.clearAllMocks();
});
afterEach(async () => {
  jest.restoreAllMocks();
  unreachable.clear();
  for (const who of [ann, cara]) await receive(bot, press(who, privateChat(who.id), 'R'));
});

it.each([
  ['text of the user', fromCara({ text: 'hello' })],
  ['file of the user', fromCara(PHOTO)],
  ['edited text', { edited_message: { ...fromCara({ text: 'hello again' }).message, edit_date: 2 } }],
  ['answer of staff', message(ann, STAFF_CHAT, { text: 'our answer', ...ANSWER })],
  ['file of staff', message(ann, STAFF_CHAT, { ...PHOTO, ...ANSWER })],
  ['internal note', message(ann, STAFF_CHAT, { text: '!note known', ...ANSWER })],
])('a %s counts', async (_name, update) => {
  await receive(bot, update);
  expect(active()).toContain(5);
});

it.each([true, false])('a text with an automatic answer counts (show_auto_replied: %s)', async (shown) => {
  cache.config.show_auto_replied = shown;
  const sent = await receive(bot, fromCara({ text: 'what is the price?' }));
  expect(sent.map((c) => c.payload.text).join()).toContain('Ten euros');
  expect(active()).toContain(5);
});

it('a text outside business hours counts', async () => {
  jest.spyOn(workflows, 'isWithinBusinessHours').mockReturnValue(false);
  await receive(bot, fromCara({ text: 'hello' }));
  expect(active()).toContain(5);
});

describe.each([['staff', ann, fromAnn, 'private:77:5', 77], ['the customer', cara, fromCara, 'private:11:5', 11]])(
  'in a private chat, of %s', (_name, who, from, button, otherSide) => {
    beforeEach(async () => {
      await receive(bot, press(who, privateChat(who.id), button));
      jest.clearAllMocks();
    });

    it.each([['text', { text: 'hello' }], ['file', PHOTO]])('a %s counts, when it arrives', async (_type, content) => {
      await receive(bot, from(content));
      expect(active()).toEqual([5]);
      unreachable.add(String(otherSide));
      await receive(bot, from(content));
      expect(active()).toEqual([5]);
    });
  });

describe('auto-close', () => {
  const daysAgo = (days: number) => new Date(Date.now() - days * 86400000);

  it('leaves an active ticket open', async () => {
    (db.getLastActivity as jest.Mock).mockResolvedValue(daysAgo(6));
    await workflows.checkAutoClose();
    expect(db.add).not.toHaveBeenCalled();
  });

  it('closes only the inactive ticket, not the others of its user', async () => {
    (db.getLastActivity as jest.Mock).mockResolvedValue(daysAgo(8));
    await workflows.checkAutoClose();
    expect((db.add as jest.Mock).mock.calls).toEqual([[5, 'closed', null, 'telegram']]);
  });
});
