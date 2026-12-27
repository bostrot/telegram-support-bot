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
  addPrivateStaff: jest.fn(), touch: jest.fn(), addTicketMessage: jest.fn(), setFirstResponseAt: jest.fn(), recordAnalyticsEvent: jest.fn(), recordCSAT: jest.fn(),
}));

import * as db from '../src/db';
import { timing } from '../src/album';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, calls, group, hidden, members, message, person, press, privateChat, receive, unreachable } from './telegram-sim';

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
let ticket: any;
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
    ticket = { ticketId: 5, userid: '77', messenger: 'telegram', status: 'open', category: 'Sales', private_staff: [] };
    findTicket.mockImplementation(async (id) => (id === ticket.ticketId ? ticket : null));
    (db.addPrivateStaff as jest.Mock).mockImplementation(async (_id, staffId) => { ticket.private_staff.push(staffId); });
    members.clear();
    hidden.clear();
    for (const who of [ann, ben]) members.add(`${chat.id}:${who.id}`);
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
    await receive(bot, press(ann, chat, BUTTON));
    await receive(bot, press(customer, privateChat(customer.id), 'private:11:5'));
    expect(sentTo(await receive(bot, message(customer, privateChat(customer.id), { text: '!note hi' })), ann.id)).toHaveLength(1);
  });

  it.each([['new', BUTTON, 'Dear Cara C.'], ['old', OLD_BUTTON, 'Dear Cara C.']])('looks up the name for a %s button', async (_kind, button, greeting) => {
    ticket.name = 'Cara C.';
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
    await receive(bot, press(ann, chat, BUTTON));
    await receive(bot, press(customer, privateChat(customer.id), 'private:11:5'));
    expect(sentTo(await receive(bot, message(customer, privateChat(customer.id), { text: 'thanks' })), ann.id)).toHaveLength(1);
    const [file] = sentTo(await receive(bot, message(customer, privateChat(customer.id), photo('mine'))), ann.id);
    expect(file.payload.caption).toContain('Cara');
    expect(file.payload.caption).toContain('mine');
  });

  describe('when the ticket was closed meanwhile', () => {
    beforeEach(async () => {
      await receive(bot, press(ann, chat, BUTTON));
      await receive(bot, press(customer, privateChat(customer.id), 'private:11:5'));
      ticket.status = 'closed';
    });
    const fromCustomer = (content: Record<string, unknown>) => receive(bot, message(customer, privateChat(customer.id), content));

    it('still knows who the customer is', async () => {
      (db.getTicketByUserId as jest.Mock).mockImplementation(async () => ticket);
      // Opening a ticket replaces the closed one, which gets a new number
      (db.add as jest.Mock).mockImplementation(async () => { ticket = { ...ticket, ticketId: 6, status: 'open' }; });
      for (const file of ['first', 'second']) {
        const sent = await fromCustomer(photo(file));
        expect(sentTo(sent, ann.id).map((c) => c.payload.caption)).toEqual([expect.stringMatching(/#T000005 from Cara .*(first|second)$/s)]);
        expect(sentTo(sent, customer.id)).toEqual([]);
      }
      expect(db.add).not.toHaveBeenCalled();
      (db.add as jest.Mock).mockReset();
    });

    it('passes on a text with !note, also when the ticket is gone', async () => {
      ticket = { ...ticket, ticketId: 6 };
      expect(sentTo(await fromCustomer({ text: '!note hi' }), ann.id)).toHaveLength(1);
      expect(db.addInternalNote).not.toHaveBeenCalled();
    });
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

describe('who may use a "Reply private" button', () => {
  const { bot } = TelegramAddon.getInstance('1:x');
  const stranger = person(66, 'Stan');
  const BILLING_GROUP = group(-300);
  const REFUSED = { text: 'Sorry, this button is not available to you or no longer works.', show_alert: true };
  const TEXT = { text: 'a private text' };

  beforeEach(() => {
    unreachable.clear();
    members.clear();
    hidden.clear();
    members.add('-100:11').add('-200:12');
    ticket = { ticketId: 5, userid: '77', name: 'Cara', messenger: 'telegram', status: 'open', category: 'Sales', private_staff: [] };
    findTicket.mockReset().mockImplementation(async (id) => (id === ticket.ticketId ? ticket : null));
    (db.addPrivateStaff as jest.Mock).mockReset().mockImplementation(async (_id, staffId) => { ticket.private_staff.push(staffId); });
    (db.getTicketByUserId as jest.Mock).mockResolvedValue(null);
  });
  afterEach(async () => {
    for (const who of [ann, ben, customer, stranger]) await receive(bot, press(who, privateChat(who.id), END));
  });

  /** Presses a button and writes a text to the bot; returns who got that text privately. */
  const reaches = async (who: any, chat: any, data: string) => {
    const pressed = await receive(bot, press(who, chat, data));
    const written = await receive(bot, message(who, privateChat(who.id), TEXT));
    const to = written.filter((c) => c.payload.text?.startsWith('Dear')).map((c) => c.payload.chat_id);
    if (to.length === 0) {
      expect(popup(pressed)).toEqual(REFUSED);
      expect(pressed).toHaveLength(pressed.filter((c) => ['answerCallbackQuery', 'getChatMember'].includes(c.method)).length);
    }
    return to;
  };

  it.each([
    ['the staff chat', ann, STAFF_CHAT],
    ['the group of the category', ben, SALES_GROUP],
  ])('lets staff in %s write to the customer, with new and old buttons', async (_name, who, chat) => {
    expect(await reaches(who, chat, BUTTON)).toEqual(['77']);
    expect(await reaches(who, chat, OLD_BUTTON)).toEqual(['77']);
  });

  it.each([
    ['another category', BILLING_GROUP],
    ['a group that is not for staff', group(-900)],
  ])('refuses in the group of %s', async (_name, chat) => {
    expect(await reaches(ben, chat, BUTTON)).toEqual([]);
    expect(await reaches(ben, chat, OLD_BUTTON)).toEqual([]);
  });

  it('refuses strangers in a private chat', async () => {
    for (const data of [BUTTON, OLD_BUTTON, 'private:11:5', '11---Ann---Sales---5', 'private:66:5']) {
      expect(await reaches(stranger, privateChat(66), data)).toEqual([]);
    }
  });

  it('refuses a colleague for whom the private chat was not opened', async () => {
    await receive(bot, press(ann, STAFF_CHAT, BUTTON));
    expect(await reaches(ben, privateChat(12), BUTTON)).toEqual([]);
  });

  it('refuses a person who is not the customer of the ticket the button names', async () => {
    for (const data of ['private:78:5', '78---Olaf---Sales---5']) expect(await reaches(ann, STAFF_CHAT, data)).toEqual([]);
  });

  it('lets the customer write only to staff who wrote to them', async () => {
    await receive(bot, press(ann, STAFF_CHAT, BUTTON));
    expect(await reaches(customer, privateChat(77), 'private:11:5')).toEqual(['11']);
    await receive(bot, press(customer, privateChat(77), END));
    for (const data of ['private:12:5', 'private:78:5', 'private:77:5', '78---Olaf---Sales---5']) {
      expect(await reaches(customer, privateChat(77), data)).toEqual([]);
    }
  });

  it('lets both sides go on in the private chat', async () => {
    await receive(bot, press(ann, STAFF_CHAT, BUTTON));
    await receive(bot, press(ann, privateChat(11), END));
    expect(await reaches(ann, privateChat(11), BUTTON)).toEqual(['77']);
  });

  it('refuses staff who have left the group', async () => {
    await receive(bot, press(ann, STAFF_CHAT, BUTTON));
    await receive(bot, press(ann, privateChat(11), END));
    members.clear();
    expect(await reaches(ann, privateChat(11), BUTTON)).toEqual([]);
    expect(await reaches(customer, privateChat(77), 'private:11:5')).toEqual([]);
  });

  it('goes by what it remembers when a group hides its members', async () => {
    await receive(bot, press(ann, STAFF_CHAT, BUTTON));
    hidden.add('-100').add('-200');
    expect(await reaches(customer, privateChat(77), 'private:11:5')).toEqual(['11']);
    await receive(bot, press(customer, privateChat(77), END));
    expect(await reaches(customer, privateChat(77), '12---Ben---Sales---5')).toEqual([]);
  });

  it('keeps old buttons in private chats working for both sides', async () => {
    expect(await reaches(customer, privateChat(77), '12---Ben---Sales---5')).toEqual(['12']);
    expect(await reaches(ben, privateChat(12), BUTTON)).toEqual(['77']);
    expect(await reaches(ann, privateChat(11), OLD_BUTTON)).toEqual(['77']);
  });

  it('takes only a button that the message has', async () => {
    const old = '12---Ben---Sales---5';
    const refused = await receive(bot, press(customer, privateChat(77), old, 'private:11:5'));
    expect(popup(refused)).toEqual(REFUSED);
    expect(popup(await receive(bot, press(customer, privateChat(77), old, old))).text).toBe('Instructions sent!');
  });

  it.each(['private:77:99', '77---Cara---Sales---99', '77---Cara---undefined---undefined', '77---x', 'private:77:x', 'private:77', 'zzz'])(
    'answers "%s" politely and does nothing', async (data) => {
      expect(await reaches(ann, STAFF_CHAT, data)).toEqual([]);
      expect(db.addPrivateStaff).not.toHaveBeenCalled();
    });

  it('leaves an open private chat alone when another button is refused', async () => {
    await receive(bot, press(ann, STAFF_CHAT, BUTTON));
    expect(popup(await receive(bot, press(ann, STAFF_CHAT, 'private:78:5')))).toEqual(REFUSED);
    expect(sentTo(await receive(bot, message(ann, privateChat(11), TEXT)), 77)).toHaveLength(1);
  });
});
