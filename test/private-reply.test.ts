// "Reply private" end to end with the real grammY sessions: it belongs to the person who pressed it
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
          { name: 'Sales', msg: 'Hello from sales', group_id: -200 },
          { name: 'Billing', msg: 'Hello from billing', group_id: -300 },
        ],
        allow_private: true, anonymous_replies: true, autoreply_confirmation: false,
        spam_time: 1, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
jest.mock('../src/db', () => ({
  checkBan: jest.fn(), addInternalNote: jest.fn(), addIdAndName: jest.fn(), add: jest.fn(), open: jest.fn((callback) => callback([])),
  getTicketById: jest.fn(), findTicket: jest.fn(), getTicketByUserId: jest.fn(), getTicketByInternalId: jest.fn(),
  addTicketMessage: jest.fn(), setFirstResponseAt: jest.fn(), recordAnalyticsEvent: jest.fn(), recordCSAT: jest.fn(),
}));

import * as db from '../src/db';
import { timing } from '../src/album';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, calls, group, message, person, press, privateChat, receive, unreachable } from './telegram-sim';

// Finds a ticket by its number alone
const findTicket = (db as unknown as { findTicket: jest.Mock }).findTicket;
const STAFF_CHAT = group(-100);
const SALES_GROUP = group(-200);
const ann = person(11, 'Ann');
const ben = person(12, 'Ben');
const customer = person(77, 'Cara');
const other = person(78, 'Olaf');
const BUTTON = 'private:77:5';
// As sent by earlier versions; people may still press it
const OLD_BUTTON = '77---Cara --- C---Sales---5';
const END = 'R';
const photo = (caption?: string) => ({ photo: [{ file_id: 'photo-1', file_unique_id: 'u', width: 1, height: 1 }], caption });
const popup = (sent: ApiCall[]) => {
  const { callback_query_id: id, ...rest } = sent.find((c) => c.method === 'answerCallbackQuery').payload;
  expect(id).toBeDefined();
  return rest;
};
const sentTo = (sent: ApiCall[], id: number) => sent.filter((c) => String(c.payload.chat_id) === String(id));

describe.each([['staff chat', STAFF_CHAT], ['category group', SALES_GROUP]])('"Reply private" pressed in the %s', (_name, chat) => {
  const { bot } = TelegramAddon.getInstance('1:x');

  beforeAll(() => {
    if (!(bot as any).started) {
      (bot as any).started = true;
      TelegramAddon.getInstance().start();
    }
  });

  beforeEach(() => {
    unreachable.clear();
    (db.add as jest.Mock).mockClear();
    (db.addInternalNote as jest.Mock).mockClear();
    (db.getTicketById as jest.Mock).mockImplementation(async (id, category) =>
      category === 'Sales' ? findTicket(Number(id)) : null);
    findTicket.mockImplementation(async (id) =>
      id === 5 ? { ticketId: 5, userid: '77', messenger: 'telegram', status: 'open' } : null);
    (db.getTicketByUserId as jest.Mock).mockImplementation(async (id) =>
      ({ ticketId: 5, userid: String(id), messenger: 'telegram', status: 'open', name: 'x' }));
  });

  afterEach(async () => {
    for (const who of [ann, ben, customer]) await receive(bot, press(who, privateChat(who.id), END));
  });

  it('sends nothing from the group to the customer, whoever writes there', async () => {
    const opened = await receive(bot, press(ann, chat, BUTTON));
    expect(sentTo(opened, ann.id)).toHaveLength(1);
    expect(popup(opened)).toEqual({ text: 'Instructions sent!', show_alert: true });

    for (const who of [ann, ben]) {
      expect(sentTo(await receive(bot, message(who, chat, { text: 'internal remark' })), customer.id)).toEqual([]);
      expect(sentTo(await receive(bot, message(who, chat, photo('internal'))), customer.id)).toEqual([]);
    }
  });

  it('keeps answers to other tickets going to the right customer', async () => {
    await receive(bot, press(ann, chat, BUTTON));
    const olafsTicket = { ticketId: 6, userid: '78', name: 'Olaf', messenger: 'telegram', status: 'open', category: 'Sales' };
    (db.getTicketById as jest.Mock).mockResolvedValue(olafsTicket);
    findTicket.mockResolvedValue(olafsTicket);
    const reply = message(ben, chat, {
      text: 'for Olaf',
      reply_to_message: { message_id: 3, date: 1, chat, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: 'Ticket #T000006 from Olaf Language: en\n\nhi' },
    });
    const sent = await receive(bot, reply);
    expect(sentTo(sent, other.id)[0].payload.text).toContain('for Olaf');
    expect(sentTo(sent, customer.id)).toEqual([]);
  });

  it('takes texts and files from the private chat of the person who pressed, and only theirs', async () => {
    await receive(bot, press(ann, chat, BUTTON));
    const text = sentTo(await receive(bot, message(ann, privateChat(ann.id), { text: 'hello Cara' })), customer.id);
    expect(text).toHaveLength(1);
    expect(text[0].payload.text).toContain('hello Cara');

    expect(sentTo(await receive(bot, message(ben, privateChat(ben.id), { text: 'not for Cara' })), customer.id)).toEqual([]);
  });

  it('sends a file without the staff name and without opening a ticket for them', async () => {
    await receive(bot, press(ann, chat, BUTTON));
    const sent = sentTo(await receive(bot, message(ann, privateChat(ann.id), photo('see here'))), customer.id);
    expect(sent.map((c) => [c.method, c.payload.photo, c.payload.caption])).toEqual([['sendPhoto', 'photo-1', 'see here']]);
    expect(db.add).not.toHaveBeenCalled();
  });

  it('keeps internal notes of staff inside, for texts, files and albums', async () => {
    timing.albumWait = 30;
    await receive(bot, press(ann, chat, BUTTON));
    const inPrivate = (content: Record<string, unknown>) => receive(bot, message(ann, privateChat(ann.id), content));
    const sent = [
      ...await inPrivate({ text: '!NOTE\nsecret text' }),
      ...await inPrivate(photo('!internal secret photo')),
      ...await inPrivate({ ...photo(), media_group_id: `a${chat.id}` }),
      ...await inPrivate({ ...photo('!note secret album'), media_group_id: `a${chat.id}` }),
    ];
    calls.length = 0;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(sentTo([...sent, ...calls], customer.id)).toEqual([]);
    expect((db.addInternalNote as jest.Mock).mock.calls.map(([id, , text]) => [id, text]))
      .toEqual([[5, 'secret text'], [5, 'secret photo'], [5, 'secret album']]);
  });

  it('sends an album to its customer even when the chat is ended right after', async () => {
    timing.albumWait = 60;
    await receive(bot, press(ann, chat, BUTTON));
    for (let i = 0; i < 2; i++) await receive(bot, message(ann, privateChat(ann.id), { ...photo(), media_group_id: `b${chat.id}` }));
    await receive(bot, press(ann, privateChat(ann.id), END));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(sentTo(calls, customer.id)).toHaveLength(2);
  });

  it('passes on what a customer writes, also with !note', async () => {
    await receive(bot, press(customer, privateChat(customer.id), 'private:11:5'));
    expect(sentTo(await receive(bot, message(customer, privateChat(customer.id), { text: '!note hi' })), ann.id)).toHaveLength(1);
  });

  it.each([['new', BUTTON, 'Dear Cara C.'], ['old', OLD_BUTTON, 'Dear Cara C.']])('looks up the name for a %s button', async (_kind, button, greeting) => {
    findTicket.mockResolvedValue({ ticketId: 5, userid: '77', messenger: 'telegram', status: 'open', name: 'Cara C.' });
    await receive(bot, press(ann, chat, button));
    const [answer] = sentTo(await receive(bot, message(ann, privateChat(ann.id), { text: 'hello' })), customer.id);
    expect(answer.payload.text).toMatch(new RegExp(`^${greeting},`));
    expect(answer.payload.reply_markup.inline_keyboard[0][0].callback_data).toBe('private:11:5');
  });

  it('keeps a name with the separator of an old button when the ticket has none', async () => {
    await receive(bot, press(ann, chat, OLD_BUTTON));
    const [answer] = sentTo(await receive(bot, message(ann, privateChat(ann.id), { text: 'hello' })), customer.id);
    expect(answer.payload.text).toMatch(/^Dear Cara --- C,/);
  });

  it('says whether the answer arrived', async () => {
    await receive(bot, press(ann, chat, BUTTON));
    const write = async () => sentTo(await receive(bot, message(ann, privateChat(ann.id), { text: 'hello' })), ann.id).map((c) => c.payload.text);
    expect(await write()).toEqual(['Message sent!']);
    unreachable.add(String(customer.id));
    expect(await write()).toEqual(['The message could not be sent.']);
  });

  it('stops when it is ended', async () => {
    await receive(bot, press(ann, chat, BUTTON));
    await receive(bot, press(ann, privateChat(ann.id), END));
    for (const where of [privateChat(ann.id), chat]) {
      expect(sentTo(await receive(bot, message(ann, where, { text: 'after the end' })), customer.id)).toEqual([]);
      expect(sentTo(await receive(bot, message(ann, where, photo())), customer.id)).toEqual([]);
    }
  });

  it('is not ended by a colleague', async () => {
    await receive(bot, press(ann, chat, BUTTON));
    await receive(bot, press(ben, privateChat(ben.id), END));
    expect(sentTo(await receive(bot, message(ann, privateChat(ann.id), { text: 'still here' })), customer.id)).toHaveLength(1);
  });

  it('does not open when the bot may not write to that person', async () => {
    unreachable.add(String(ann.id));
    const refused = await receive(bot, press(ann, chat, BUTTON));
    expect(popup(refused).text).toContain('press Start');
    unreachable.clear();
    expect(sentTo(await receive(bot, message(ann, privateChat(ann.id), { text: 'hi bot' })), customer.id)).toEqual([]);
  });

  it('lets the customer answer in private, with their name on files', async () => {
    await receive(bot, press(customer, privateChat(customer.id), 'private:11:5'));
    expect(sentTo(await receive(bot, message(customer, privateChat(customer.id), { text: 'thanks' })), ann.id)).toHaveLength(1);
    const [file] = sentTo(await receive(bot, message(customer, privateChat(customer.id), photo('mine'))), ann.id);
    expect(file.payload.caption).toContain('Cara');
    expect(file.payload.caption).toContain('mine');
  });

  it('does not make a private chat a staff chat after a press in a category group', async () => {
    await receive(bot, press(ann, chat, 'unassign:x'));
    const sent = await receive(bot, message(ann, privateChat(ann.id), { text: '/open' }));
    expect(sent.filter((c) => c.payload.text?.includes('Open Tickets'))).toEqual([]);
  });

  it('keeps a category chosen by one person in a group away from the others', async () => {
    await receive(bot, message(ann, STAFF_CHAT, { text: 'Billing' }));
    (db.getTicketByUserId as jest.Mock).mockClear();
    await receive(bot, message(ben, STAFF_CHAT, {
      text: 'answer',
      reply_to_message: { message_id: 3, date: 1, chat: STAFF_CHAT, from: { id: 1, is_bot: true, first_name: 'Bot' }, text: 'see tg://user?id=78' },
    }));
    expect(db.getTicketByUserId).toHaveBeenLastCalledWith('78', null);
  });

  it('answers the rating buttons', async () => {
    const sent = await receive(bot, press(customer, privateChat(customer.id), 'csat:5:4'));
    expect(popup(sent).text).toBe('Thank you for your feedback!');
  });

  it('accepts updates without a sender', async () => {
    await expect(receive(bot, { channel_post: { message_id: 1, date: 1, chat: { id: -900, type: 'channel', title: 'c' }, ...photo('news') } }))
      .resolves.toBeDefined();
    expect(calls).toEqual([]);
  });
});
