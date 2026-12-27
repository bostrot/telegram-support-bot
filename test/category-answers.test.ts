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
          { name: 'Returns', msg: 'Hi', group_id: '-400' },
        ],
        spam_time: 1, spam_cant_msg: 5, user_commands: [], canned_responses: [], start_keyboard: [], allow_broadcast: true, ticket_ref_codes: true,
        staff_roles: [],
      },
      ticketIDs: {}, ticketStatus: {}, ticketSent: {}, userId: '', staffMembers: new Map(), mutedTickets: new Set(),
    },
  };
});
// The real queries of src/db.ts, answered by a list instead of MongoDB
const mockTickets = [
  { ticketId: 7, userid: '77', name: 'Cara', category: 'Orders' },
  { ticketId: 8, userid: '78', name: 'Dora', category: 'Phone' },
  { ticketId: 9, userid: '79', name: 'Emil', category: 'Repairs' },
  { ticketId: 10, userid: '80', name: 'Finn', category: 'Returns' },
  { ticketId: 11, userid: '81', name: 'Gina', category: null },
].map((ticket) => ({ ...ticket, messenger: 'telegram', status: 'open' }));
const mockFind = (id: unknown) => mockTickets.find((ticket) => ticket.ticketId === Number(id)) ?? null;
jest.mock('../src/db', () => ({
  checkBan: jest.fn(), add: jest.fn(), open: jest.fn().mockResolvedValue([]), touch: jest.fn(), addTicketMessage: jest.fn(),
  reopen: jest.fn(), closeAll: jest.fn(), getAllUsers: jest.fn().mockResolvedValue([{ userid: '77', messenger: 'telegram' }]),
  addTags: jest.fn(), addInternalNote: jest.fn(), getInternalNotes: jest.fn().mockResolvedValue([]),
  getConversationHistory: jest.fn().mockResolvedValue([]),
  ban: jest.fn(), setFirstResponseAt: jest.fn(), recordAnalyticsEvent: jest.fn(), getTicketByInternalId: jest.fn().mockResolvedValue(null),
  findTicket: jest.fn(async (id) => mockFind(id)),
  getByTicketId: jest.fn(async (id) => mockFind(id)),
  getTicketById: jest.fn(async (id, category) => {
    const ticket = mockFind(id);
    return ticket && ticket.category === (category || null) ? ticket : null;
  }),
  getTicketByUserId: jest.fn().mockResolvedValue(null),
}));

import * as db from '../src/db';
import { encodeRefCode } from '../src/refcode';
import TelegramAddon from '../src/addons/telegram';
import { ApiCall, group, message, person, receive } from './telegram-sim';

const { bot } = TelegramAddon.getInstance('1:x');
const ann = person(11, 'Ann');
const textsTo = (sent: ApiCall[], id: number) => sent.filter((c) => String(c.payload.chat_id) === String(id)).map((c) => c.payload.text);
const botAccount = { id: 1, is_bot: true, first_name: 'Bot' };
const ticketText = (ticket: number) => `Ticket #T${String(ticket).padStart(6, '0')} from Cara Language: en\n\nhello`;
const reply = (chat: any, content: Record<string, unknown>, ticket = 7, author: object = botAccount) => message(ann, chat, {
  ...content,
  reply_to_message: { message_id: 3, date: 1, chat, from: author, text: ticketText(ticket) },
});
const command = (text: string) => ({ text, entities: [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] });

beforeAll(() => TelegramAddon.getInstance().start());
beforeEach(() => jest.clearAllMocks());

const CLOSED = 'This ticket is closed. Please open a new one.';
const NOT_FOUND = 'Could not find ticket in the replied message.';

describe.each([
  ['staff chat', -100, 7, 'Orders'],
  ['group of a category', -200, 7, 'Orders'],
  ['group of a sub-category', -300, 8, 'Phone'],
  ['group with an unquoted id', -400, 9, 'Repairs'],
  ['group of two categories', -400, 10, 'Returns'],
])('in the %s', (_name, chatId, ticket, category) => {
  const chat = group(chatId);
  const { userid, name } = mockFind(ticket);
  const number = `#T${String(ticket).padStart(6, '0')}`;

  it('answers a ticket of the category', async () => {
    const sent = await receive(bot, reply(chat, { text: 'our answer' }, ticket));
    expect(textsTo(sent, Number(userid))).toEqual([expect.stringContaining('our answer')]);
    expect(textsTo(sent, chatId)).toEqual([`Message sent! ${name}`]);
  });

  it('closes a ticket of the category', async () => {
    const sent = await receive(bot, reply(chat, command('/close'), ticket));
    expect(db.add).toHaveBeenLastCalledWith(userid, 'closed', category, 'telegram');
    expect(textsTo(sent, chatId)).toEqual([`Ticket ${number} Closed`]);
  });

  it('shows a ticket of the category', async () => {
    const sent = await receive(bot, message(ann, chat, command(`/ticket ${ticket}`)));
    expect(textsTo(sent, chatId)).toEqual([expect.stringContaining(name)]);
  });

  it('still reports an unknown ticket', async () => {
    const sent = await receive(bot, reply(chat, { text: 'our answer' }, 99));
    expect(textsTo(sent, chatId)).toEqual([CLOSED]);
  });
});

it.each([[-200, ['Orders']], [-300, ['Phone']], [-400, ['Repairs', 'Returns']]])('lists the open tickets of the group %i', async (chatId, names) => {
  await receive(bot, message(ann, group(chatId), command('/open')));
  expect(db.open).toHaveBeenLastCalledWith(names);
});

it('gives no staff rights in other groups', async () => {
  const sent = await receive(bot, reply(group(-900), { text: 'our answer' }));
  expect(textsTo(sent, 77)).toEqual([]);
});

const changes = () => [db.add, db.ban, db.reopen, db.closeAll, db.addTags, db.addInternalNote, db.setFirstResponseAt, db.addTicketMessage];
const expectNoChange = () => changes().forEach((change) => expect(change).not.toHaveBeenCalled());

// Once with an id in quotes and once without
describe.each([['quoted', -200, 8], ['unquoted', -400, 7], ['unquoted', -400, 11]])('a category group with a %s id (%i)', (_name, chatId, foreign) => {
  const chat = group(chatId);

  it(`does not answer ticket ${foreign} of others`, async () => {
    const sent = await receive(bot, reply(chat, { text: 'our answer' }, foreign));
    expect(sent.map((c) => [c.payload.chat_id, c.payload.text])).toEqual([[String(chatId), CLOSED]]);
    expectNoChange();
  });

  it.each(['/close', '/ban', '/reopen', '/unban'])(`refuses %s for ticket ${foreign}`, async (text) => {
    const sent = await receive(bot, reply(chat, command(text), foreign));
    expect(textsTo(sent, chatId)).toEqual([NOT_FOUND]);
    expect(sent).toHaveLength(1);
    expectNoChange();
  });

  it.each(['/tag vip', '/note x', '/notes', '/priority high', '/mute', '/unassign'])(`refuses %s for ticket ${foreign}`, async (text) => {
    const sent = await receive(bot, reply(chat, command(text), foreign));
    expect(textsTo(sent, chatId)).toEqual(['Could not find ticket ID in the replied message.']);
    expectNoChange();
  });

  it(`does not show ticket ${foreign}`, async () => {
    const byNumber = await receive(bot, message(ann, chat, command(`/ticket ${foreign}`)));
    expect(textsTo(byNumber, chatId)).toEqual([expect.stringContaining('Usage: /ticket')]);
    const byReply = await receive(bot, reply(chat, command('/ticket'), foreign));
    expect(textsTo(byReply, chatId)).toEqual([expect.stringContaining('Usage: /ticket')]);
    const byCode = await receive(bot, message(ann, chat, command(`/ref ${encodeRefCode(foreign)}`)));
    expect(textsTo(byCode, chatId)).toEqual([expect.stringContaining('No ticket found')]);
  });

  it.each(['/clear', '/broadcast hello'])('refuses %s', async (text) => {
    const sent = await receive(bot, message(ann, chat, command(text)));
    expect(sent.map((c) => [c.payload.chat_id, c.payload.text])).toEqual([[String(chatId), 'This command works only in the main staff chat.']]);
    expect(db.closeAll).not.toHaveBeenCalled();
  });
});

describe.each([
  ['a person', { id: 11, is_bot: false, first_name: 'Ann' }],
  ['another bot', { id: 2, is_bot: true, first_name: 'Other' }],
])('a ticket number written by %s', (_name, author) => {
  it('is not accepted in a category group', async () => {
    const answer = await receive(bot, reply(group(-200), { text: 'our answer' }, 7, author));
    expect(answer).toEqual([]);
    await receive(bot, reply(group(-200), command('/ban'), 7, author));
    await receive(bot, reply(group(-200), command('/close'), 7, author));
    expectNoChange();
  });

  it('is accepted in the main staff chat', async () => {
    const sent = await receive(bot, reply(group(-100), { text: 'our answer' }, 7, author));
    expect(textsTo(sent, 77)).toHaveLength(1);
  });
});

it('keeps /clear and /broadcast in the main staff chat', async () => {
  await receive(bot, message(ann, group(-100), command('/clear')));
  expect(db.closeAll).toHaveBeenCalledTimes(1);
  const sent = await receive(bot, message(ann, group(-100), command('/broadcast hello')));
  expect(textsTo(sent, 77)).toEqual(['hello']);
});

it('reopens and unbans only within the category, and everywhere from the main staff chat', async () => {
  await receive(bot, reply(group(-200), command('/reopen')));
  expect(db.reopen).toHaveBeenLastCalledWith('77', 'Orders', 'telegram');
  await receive(bot, reply(group(-200), command('/unban')));
  expect(db.add).toHaveBeenLastCalledWith('77', 'closed', 'Orders', 'telegram');
  await receive(bot, reply(group(-100), command('/reopen')));
  expect(db.reopen).toHaveBeenLastCalledWith('77', '', 'telegram');
});

describe.each([['main staff chat', -100, ''], ['group of the category', -200, 'Orders']])('a ban in the %s', (_name, chatId, category) => {
  const orders = mockFind(7);
  beforeEach(() => {
    (db.ban as jest.Mock).mockImplementation(async (id) => { mockFind(id).status = 'banned'; });
  });
  afterEach(() => {
    Object.assign(orders, { status: 'open', messenger: 'telegram' });
  });

  it.each(['telegram', 'signal'])('is lifted with /unban as a reply to the same message, for a user of %s', async (messenger) => {
    orders.messenger = messenger;
    expect(textsTo(await receive(bot, reply(group(chatId), command('/ban'))), chatId)).toEqual(['User with ticket #T000007 Banned']);
    expect(db.ban).toHaveBeenCalledWith(7);
    expect(textsTo(await receive(bot, reply(group(chatId), command('/unban'))), chatId)).toEqual(['User with ticket #T000007 unbanned']);
    expect(db.add).toHaveBeenLastCalledWith('77', 'closed', category, messenger);
  });

  it('keeps answers from the user', async () => {
    await receive(bot, reply(group(chatId), command('/ban')));
    const sent = await receive(bot, reply(group(chatId), { text: 'our answer' }));
    expect(textsTo(sent, 77)).toEqual([]);
    expect(textsTo(sent, chatId)).toEqual([CLOSED]);
  });
});
