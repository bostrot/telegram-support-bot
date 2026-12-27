// Two bots that use one database, where both have a ticket #1. The real src/db.ts and
// commands run on a list instead of MongoDB.
/* eslint-disable @typescript-eslint/no-require-imports */
jest.unmock('../src/db');
const mockData: Record<string, any[]> = {};
let mockClock = 0;
let mockNoList = false;
jest.mock('mongoose', () => {
  const Schema: any = jest.fn(() => ({ index: jest.fn() }));
  Schema.Types = { Mixed: {} };
  // Mongoose casts what a query asks for to the type of the field
  const same = (value: any, want: any) => String(value ?? null) === String(want ?? null);
  const matches = (doc: any, filter: any = {}): boolean => Object.entries(filter).every(([key, want]: [string, any]) => {
    if (key === '$or') return want.some((option: any) => matches(doc, option));
    if (want?.$in) return want.$in.includes(doc[key]);
    if (want?.$gt !== undefined) return doc[key] > want.$gt;
    if (want?.$gte || want?.$lte) return !(doc[key] < want.$gte) && !(doc[key] > want.$lte);
    return same(doc[key], want);
  });
  const model = (name: string) => {
    // Like Mongoose, which turns the name of a model into the name of its collection
    const collection = `${name.toLowerCase()}s`;
    const list = () => (mockData[collection] ??= []);
    const found = (filter: any) => list().filter((doc) => matches(doc, filter)).sort((a, b) => b.timestamp - a.timestamp);
    const query = (docs: any[], one = false): any => ({
      sort: () => query(docs, one), lean: () => query(docs, one), select: () => query(docs, one),
      skip: (n: number) => query(docs.slice(n), one), limit: (n: number) => query(n ? docs.slice(0, n) : docs, one),
      then: (done: any, failed: any) => Promise.resolve(one ? docs[0] ?? null : docs).then(done, failed),
    });
    const update = async (docs: any[], { $set }: any) => docs.forEach((doc) => Object.assign(doc, $set));
    return class {
      static collection = { name: collection };
      _id = {};
      timestamp = new Date(Date.now() + ++mockClock);
      constructor(fields: any) { Object.assign(this, fields); }
      async save() { if (!list().includes(this)) list().push(this); }
      static find = (filter: any) => query(found(filter));
      static findOne = (filter: any) => query(found(filter), true);
      static exists = async (filter: any) => found(filter)[0] ?? null;
      static distinct = async (field: string, filter?: any) => [...new Set(found(filter).map((doc) => doc[field]))];
      static updateOne = async (filter: any, change: any) => update(found(filter).slice(0, 1), change);
      static updateMany = async (filter: any, change: any) => update(found(filter), change);
      static findOneAndUpdate = async (filter: any, change: any) => update(found(filter).slice(0, 1), change);
      static deleteMany = async ({ _id: { $in: ids } }: any) => { mockData[collection] = list().filter((doc) => !ids.includes(doc._id)); };
    };
  };
  const connection = {
    on: jest.fn(),
    db: {
      listCollections: ({ name }: { name: RegExp }) => ({
        toArray: async () => {
          if (mockNoList) throw new Error('not authorized');
          return Object.keys(mockData).filter((key) => name.test(key)).map((key) => ({ name: key }));
        },
      }),
    },
  };
  const mongoose = { __esModule: true, Schema, model, connection, connect: jest.fn().mockResolvedValue({}) };
  return { ...mongoose, default: mongoose };
});
const mockSent: string[] = [];
jest.mock('../src/middleware', () => ({
  strictEscape: (text: string) => text,
  reply: jest.fn(async (_ctx: any, text: string) => { mockSent.push(text); }),
  sendMessage: jest.fn(async (_chat: any, _messenger: any, text: string) => { mockSent.push(text); return '1'; }),
}));
const mockAskAi = jest.fn().mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });
jest.mock('openai', () => {
  const OpenAI = function() { return { chat: { completions: { create: mockAskAi } } }; };
  return { __esModule: true, default: OpenAI, OpenAI };
});

interface TestBot {
  db: typeof import('../src/db');
  commands: typeof import('../src/commands');
  workflows: typeof import('../src/workflows');
  analytics: typeof import('../src/analytics');
  llm: typeof import('../src/addons/llm');
}

/** Loads the bot once more, with a token of its own, like a second process. */
function startBot(token: string): TestBot {
  let bot: TestBot;
  jest.isolateModules(() => {
    const { defaultLanguage } = jest.requireActual('../src/language');
    jest.doMock('../src/cache', () => ({
      __esModule: true,
      default: {
        config: {
          owner_id: '9', bot_token: token, staffchat_id: '-100', staffchat_type: 'telegram', parse_mode: 'HTML',
          language: defaultLanguage, categories: [], webhooks: [], staff_roles: [], llm_memory_depth: 3, auto_close_after_days: 7,
        },
        ticketIDs: {}, ticketStatus: {}, ticketSent: {}, staffMembers: new Map(), mutedTickets: new Set(), recoveryBaseline: 0,
      },
    }));
    bot = {
      db: require('../src/db'), commands: require('../src/commands'), workflows: require('../src/workflows'),
      analytics: require('../src/analytics'), llm: require('../src/addons/llm'),
    };
  });
  return bot;
}

const TOKEN_A = '1:aaaaa';
const TOKEN_B = '2:bbbbb';
const daysAgo = (days: number) => new Date(Date.now() - days * 86400000);
const openTicket = ({ db }: TestBot, userid: string, fields = {}) =>
  new (db.Supportee as any)({ ticketId: 1, userid, name: `user ${userid}`, messenger: 'telegram', status: 'open', category: null, ...fields }).save();
const history = async ({ db }: TestBot) => (await db.getConversationHistory(1)).map(({ text }) => text).reverse();
/** What staff see for /ticket 1. */
async function ticketCommand({ commands }: TestBot): Promise<string> {
  mockSent.length = 0;
  await commands.ticketCommand({ session: { admin: true }, match: '1', message: {}, chat: { id: '-100' }, from: { id: 5 } } as any);
  return mockSent.join('\n');
}
/** A record as versions up to 7.0.0 stored it. */
const oldRecord = (collection: string, fields: object) =>
  (mockData[collection] ??= []).push({ _id: {}, ticketId: 1, timestamp: new Date(), ...fields });
const oldMessage = (sender: string, text: string) => oldRecord('ticketmessages', { sender: 'user', sender_id: sender, text });

let a: TestBot;
let b: TestBot;
beforeEach(async () => {
  for (const name of Object.keys(mockData)) delete mockData[name];
  mockNoList = false;
  mockAskAi.mockClear();
  a = startBot(TOKEN_A);
  b = startBot(TOKEN_B);
  await openTicket(a, '77');
  await openTicket(b, '88');
});

describe('two bots with the same ticket number', () => {
  it('/ticket shows only messages and notes of its own bot', async () => {
    await a.db.addTicketMessage(1, 'user', '77', 'text for A');
    await b.db.addTicketMessage(1, 'user', '88', 'text for B');
    await a.db.addInternalNote(1, '5', 'note of A');
    const shownByA = await ticketCommand(a);
    expect(shownByA).toContain('text for A');
    expect(shownByA).not.toContain('text for B');
    const shownByB = await ticketCommand(b);
    expect(shownByB).toContain('text for B');
    expect(shownByB).not.toContain('text for A');
    expect(await a.db.getInternalNotes(1)).toHaveLength(1);
    expect(await b.db.getInternalNotes(1)).toEqual([]);
  });

  it('the AI gets only the conversation of its own bot', async () => {
    await a.db.addTicketMessage(1, 'user', '77', 'text for A');
    await b.db.addTicketMessage(1, 'user', '88', 'text for B');
    await b.llm.getResponseFromLLM({ message: { text: 'question' } } as any, 1);
    const asked = JSON.stringify(mockAskAi.mock.calls);
    expect(asked).toContain('text for B');
    expect(asked).not.toContain('text for A');
  });

  it('trimming one conversation leaves the other one alone', async () => {
    await a.db.addTicketMessage(1, 'user', '77', 'text for A');
    for (const text of ['1', '2', '3', '4']) await b.db.addTicketMessage(1, 'user', '88', text);
    expect(await history(a)).toEqual(['text for A']);
    expect(await history(b)).toEqual(['2', '3', '4']);
  });

  it('an album is not added to the entry of another bot', async () => {
    await a.db.addAlbumMessage(1, '77', 'album', '[photo]', 'of A');
    await b.db.addAlbumMessage(1, '88', 'album', '[photo]', 'of B');
    expect(await history(a)).toEqual(['[photo] of A']);
    expect(await history(b)).toEqual(['[photo] of B']);
  });

  it('statistics count only the own bot', async () => {
    await a.db.recordAnalyticsEvent('ticket_created', 1);
    await a.db.recordCSAT(1, 5);
    expect(await a.db.getAnalyticsEvents()).toHaveLength(2);
    expect(await b.db.getAnalyticsEvents()).toEqual([]);
    expect(await a.db.isNewTicket(1)).toBe(false);
    expect(await b.db.isNewTicket(1)).toBe(true);
  });

  it('closing a ticket does not end the one of the other bot', async () => {
    await a.db.recordAnalyticsEvent('ticket_created', 1);
    await b.db.recordAnalyticsEvent('ticket_created', 1);
    await a.db.recordAnalyticsEvent('ticket_closed', 1);
    expect(await a.db.isNewTicket(1)).toBe(true);
    expect(await b.db.isNewTicket(1)).toBe(false);
  });

  it('auto-close does not go by the activity of the other bot', async () => {
    const ticketOf = ({ db }: TestBot) => mockData[db.Supportee.collection.name][0];
    ticketOf(a).last_activity_at = daysAgo(8);
    ticketOf(b).last_activity_at = daysAgo(8);
    await b.db.addTicketMessage(1, 'user', '88', 'still here');
    await a.workflows.checkAutoClose();
    await b.workflows.checkAutoClose();
    expect(ticketOf(a).status).toBe('closed');
    expect(ticketOf(b).status).toBe('open');
  });

  it('a new token starts new tickets, which do not get the records of the old ones', async () => {
    await a.db.addTicketMessage(1, 'user', '77', 'text for A');
    const renewed = startBot('1:ccccc');
    await openTicket(renewed, '99');
    expect(await history(renewed)).toEqual([]);
  });

  it('a restart keeps the records', async () => {
    await a.db.addTicketMessage(1, 'user', '77', 'text for A');
    const restarted = startBot(TOKEN_A);
    await restarted.db.connect();
    expect(await history(restarted)).toEqual(['text for A']);
  });
});

describe('records of version 7.0.0 and earlier', () => {
  const notUsed = async (bot: TestBot) => {
    await bot.db.connect();
    const shown = await ticketCommand(bot);
    expect(shown).toContain('#T000001');
    expect(shown).not.toContain('old text');
    expect(await bot.db.getInternalNotes(1)).toEqual([]);
    expect(await bot.db.getAnalyticsEvents()).toEqual([]);
    expect(mockData.ticketmessages[0]).toMatchObject({ text: 'old text' });
    expect(mockData.ticketmessages[0].bot).toBeUndefined();
  };
  beforeEach(() => {
    oldMessage('77', 'old text');
    oldRecord('internalnotes', { author_id: '5', text: 'old note' });
    oldRecord('analyticsevents', { type: 'ticket_created' });
  });

  it('are neither used nor changed when several bots share the database', async () => {
    await notUsed(a);
    await notUsed(b);
  });

  it('are kept when messages are trimmed or the memory is off', async () => {
    await a.db.connect();
    for (const text of ['1', '2', '3', '4']) await a.db.addTicketMessage(1, 'user', '77', text);
    expect(mockData.ticketmessages.map(({ text }) => text)).toEqual(['old text', '2', '3', '4']);
  });

  it('do not close a ticket of which nothing else is known, its time starts now', async () => {
    await a.db.connect();
    await a.workflows.checkAutoClose();
    const [ticket] = mockData[a.db.Supportee.collection.name];
    expect(ticket.status).toBe('open');
    ticket.last_activity_at = daysAgo(8);
    await a.workflows.checkAutoClose();
    expect(ticket.status).toBe('closed');
  });

  describe('in a database with one bot', () => {
    beforeEach(() => { delete mockData[b.db.Supportee.collection.name]; });

    it('stay its history, also when a second bot joins later', async () => {
      await a.db.connect();
      await openTicket(b, '88');
      await b.db.connect();
      const restarted = startBot(TOKEN_A);
      await restarted.db.connect();
      expect(await ticketCommand(restarted)).toContain('old text');
      expect(await restarted.db.getInternalNotes(1)).toHaveLength(1);
      expect(await restarted.db.getAnalyticsEvents()).toHaveLength(1);
      expect(await history(b)).toEqual([]);
    });

    it('are not used when somebody unknown wrote one of them', async () => {
      oldMessage('88', 'text for a bot that is gone');
      await notUsed(a);
    });

    it('are not used when one has a ticket number this bot never gave out', async () => {
      oldRecord('internalnotes', { ticketId: 2, author_id: '5', text: 'note of a bot that is gone' });
      await notUsed(a);
    });

    it('are not used when the database does not tell which bots it has', async () => {
      mockNoList = true;
      await notUsed(a);
    });
  });
});
