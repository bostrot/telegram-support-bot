// The conversation memory of src/db.ts, with a list instead of MongoDB
jest.unmock('../src/db');
const mockLists: Record<string, any[]> = {};
let mockClock = 0;
jest.mock('mongoose', () => {
  const Schema: any = jest.fn(() => ({ index: jest.fn() }));
  Schema.Types = { Mixed: {} };
  const matches = (doc: any, filter: any) => Object.entries(filter).every(([key, want]: [string, any]) =>
    (want?.$in ? want.$in.includes(doc[key]) : doc[key] === want));
  const model = (name: string) => {
    const list = () => (mockLists[name] ??= []);
    /** Newest first, as every query here asks for. */
    const found = (filter: any) => list().filter((doc) => matches(doc, filter)).sort((a, b) => b.timestamp - a.timestamp);
    const query = (docs: any[], one = false): any => ({
      sort: () => query(docs, one), lean: () => query(docs, one),
      skip: (n: number) => query(docs.slice(n), one), limit: (n: number) => query(n ? docs.slice(0, n) : docs, one),
      then: (done: any, failed: any) => Promise.resolve(one ? docs[0] ?? null : docs).then(done, failed),
    });
    return class {
      _id = {};
      timestamp = new Date(++mockClock);
      constructor(fields: any) { Object.assign(this, fields); }
      async save() { if (!list().includes(this)) list().push(this); }
      static find = (filter: any) => query(found(filter));
      static findOne = (filter: any) => query(found(filter), true);
      static deleteMany = async ({ _id: { $in: ids } }: any) => { mockLists[name] = list().filter((doc) => !ids.includes(doc._id)); };
    };
  };
  const mongoose = { __esModule: true, Schema, model };
  return { ...mongoose, default: mongoose };
});
jest.mock('../src/cache', () => ({ __esModule: true, default: { config: { webhooks: [] }, recoveryBaseline: 0 } }));

import cache from '../src/cache';
import * as db from '../src/db';
import { ISupportee } from '../src/db';
import { Context } from '../src/interfaces';
import { recordFile } from '../src/usermessage';

const texts = () => (mockLists.TicketMessage ?? []).map((entry) => entry.text);
const write = async (...messages: string[]) => {
  for (const text of messages) await db.addTicketMessage(1, 'user', '77', text);
};
const file = (caption = '', album?: string, type = 'photo') => recordFile(
  { ticketId: 1 } as ISupportee,
  { message: { from: { id: 77 }, caption, media_group_id: album } } as unknown as Context,
  type,
);

beforeEach(() => {
  for (const name of Object.keys(mockLists)) delete mockLists[name];
  delete (cache.config as any).llm_memory_depth;
});

describe('llm_memory_depth', () => {
  it('keeps the last messages of a ticket, ten by default', async () => {
    await write(...Array.from({ length: 12 }, (_, i) => `text ${i}`));
    expect(texts()).toHaveLength(10);
    cache.config.llm_memory_depth = 2;
    await write('newest');
    expect(texts()).toEqual(['text 11', 'newest']);
  });

  it('stores nothing at all with 0, and drops what the ticket still has', async () => {
    await write('from before');
    cache.config.llm_memory_depth = 0;
    await write('text');
    await db.addTicketMessage(1, 'staff', '11', 'answer');
    await file('caption');
    await Promise.all([file('caption', 'a'), file('', 'a')]);
    expect(texts()).toEqual([]);
    expect(await db.getConversationHistory(1)).toEqual([]);
  });

  it('still tells when somebody last wrote, for auto_close_after_days', async () => {
    expect(await db.getLastActivity(1)).toBeNull();
    cache.config.llm_memory_depth = 0;
    await db.recordAnalyticsEvent('ticket_created', 1);
    await write('text');
    const [{ timestamp }] = mockLists.AnalyticsEvent;
    expect(await db.getLastActivity(1)).toEqual(timestamp);
    await db.recordAnalyticsEvent('ticket_escalated', 1);
    expect(await db.getLastActivity(1)).toEqual(timestamp);
  });
});

describe('an album', () => {
  it('is one entry, with its captions, and leaves the texts before it', async () => {
    await write('one', 'two', 'three');
    await Promise.all(Array.from({ length: 10 }, (_, i) => file(i === 4 ? 'my cat' : '', 'a')));
    expect(texts()).toEqual(['one', 'two', 'three', '[photo] my cat']);
  });

  it('is an entry of its own, and so is a single file', async () => {
    await Promise.all([file('', 'a'), file('', 'a')]);
    await Promise.all([file('', 'b', 'video'), file('', 'b')]);
    await file('single');
    await file();
    expect(texts()).toEqual(['[photo]', '[video]', '[photo] single', '[photo]']);
  });
});
