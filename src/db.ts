import mongoose from 'mongoose';
import cache from './cache';
import { Messenger, TicketPriority } from './interfaces';
import * as log from './logger'

// Lazy config accessors — defer reading cache.config until runtime
// to avoid circular module initialization issues (index → migrate → db → cache)
function getMongoUri(): string {
  return cache.config?.mongodb_uri || process.env.MONGO_URI || 'mongodb://localhost:27017/support';
}

function getBotTokenSuffix(): string {
  return cache.config?.bot_token?.slice(-5) || '';
}

function getCollectionName(): string {
  return `bot_${cache.config?.owner_id}_${getBotTokenSuffix()}`;
}

export interface ISupportee extends mongoose.Document {
  ticketId: number;
  userid: string;
  internalIds: Array<number> | null;
  name: string | null;
  messenger: Messenger;
  status: string;
  category: string | null;
  // Team collaboration fields
  assigned_to: string | null;
  tags: string[];
  priority: TicketPriority;
  // AI triage fields
  triage_category: string | null;
  triage_summary: string | null;
  sentiment_score: number | null;
  // Analytics fields
  first_response_at: Date | null;
  closed_at: Date | null;
  /** When something last happened in the ticket (see `touch`); unset in tickets of earlier versions. */
  last_activity_at?: Date;
  /** Staff members with a private chat about this ticket ("Reply private"). */
  private_staff: string[];
  // Alias of ticketId (schema `alias: 'id'`); no longer declared on mongoose.Document in v9
  id?: any;
}

export const SupporteeSchema = new mongoose.Schema<ISupportee>({
  ticketId: { type: Number, required: true, unique: true, alias: 'id' },
  userid: { type: String, required: true },
  internalIds: { type: [Number], required: false },
  name: { type: String, required: false },
  messenger: { type: String, required: true },
  status: { type: String, default: 'open' },
  category: { type: String, default: null },
  assigned_to: { type: String, default: null },
  tags: { type: [String], default: [] },
  priority: { type: String, enum: ['low', 'normal', 'high', 'urgent'], default: 'normal' as TicketPriority },
  triage_category: { type: String, default: null },
  triage_summary: { type: String, default: null },
  sentiment_score: { type: Number, default: null },
  first_response_at: { type: Date, default: null },
  closed_at: { type: Date, default: null },
  last_activity_at: { type: Date, required: false },
  private_staff: { type: [String], default: [] },
});

const Supportee = mongoose.model(getCollectionName(), SupporteeSchema);

// Mongoose 9 types filters strictly; ids arrive as string | number and are cast at runtime
type LooseFilter = mongoose.QueryFilter<any>;

export { Supportee };

// --- New collections for team collaboration & analytics ---
//
// Unlike the tickets, all bots that use the same database share these collections, and every
// bot numbers its tickets from 1. So each record names its bot, and every query must too.

/**
 * What records of this bot carry in `bot`: the name of its ticket collection, because ticket
 * numbers are unique exactly there. A new token (or owner_id) starts a new ticket collection,
 * whose numbers begin at 1 again, so the records of the old one must not match either.
 */
const thisBot = (): string => Supportee.collection.name;

export interface ITicketMessage extends mongoose.Document {
  /** See `thisBot`; unset in records of version 7.0.0 and earlier. */
  bot: string;
  ticketId: number;
  sender: 'user' | 'staff' | 'ai';
  sender_id: string;
  text: string;
  timestamp: Date;
  /** The album the files of this entry belong to. */
  album?: string;
}

const TicketMessageSchema = new mongoose.Schema<ITicketMessage>({
  bot: { type: String, required: true },
  ticketId: { type: Number, required: true },
  sender: { type: String, enum: ['user', 'staff', 'ai'], required: true },
  sender_id: { type: String, default: '' },
  text: { type: String, required: true },
  timestamp: { type: Date, default: Date.now },
  album: { type: String, required: false },
});

const TicketMessage = mongoose.model('TicketMessage', TicketMessageSchema);

export interface IAnalyticsEvent extends mongoose.Document {
  bot: string;
  type: string;
  ticketId: number;
  timestamp: Date;
  agent_id: string | null;
  metadata: Record<string, any>;
}

const AnalyticsEventSchema = new mongoose.Schema<IAnalyticsEvent>({
  bot: { type: String, required: true },
  type: { type: String, required: true },
  ticketId: { type: Number, required: true },
  timestamp: { type: Date, default: Date.now },
  agent_id: { type: String, default: null },
  metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
});

// Looked up for every message of a user (isNewTicket)
AnalyticsEventSchema.index({ ticketId: 1, timestamp: -1 });

const AnalyticsEvent = mongoose.model('AnalyticsEvent', AnalyticsEventSchema);

export interface IInternalNote extends mongoose.Document {
  bot: string;
  ticketId: number;
  author_id: string;
  text: string;
  timestamp: Date;
}

const InternalNoteSchema = new mongoose.Schema<IInternalNote>({
  bot: { type: String, required: true },
  ticketId: { type: Number, required: true },
  author_id: { type: String, required: true },
  text: { type: String, required: true },
  timestamp: { type: Date, default: Date.now },
});

const InternalNote = mongoose.model('InternalNote', InternalNoteSchema);

export async function connect() {
  mongoose.connection.on('open', () => {
    log.info('Connected to mongo server.');
  });

  mongoose.connection.on('error', (err) => {
    log.info('Could not connect to mongo server!', err);
    process.exit(1);
  });

  const connection = await mongoose.connect(getMongoUri(), {
    serverSelectionTimeoutMS: 5000,
  });

  await claimOldRecords();
  return connection;
}

/** What the shared collections have in common. */
interface OwnedRecord {
  bot: string;
  ticketId: number;
}

/**
 * Whether records that name no bot can only be from this one: no other bot has tickets in
 * the database, this one has given out all their ticket numbers, and everybody who wrote one
 * of the messages is its user. The last two notice a bot whose tickets were deleted.
 */
async function isOnlyBot(models: Array<mongoose.Model<OwnedRecord>>): Promise<boolean> {
  const ticketCollections = await mongoose.connection.db!
    .listCollections({ name: /^bot_/ }, { nameOnly: true })
    .toArray();
  if (ticketCollections.some(({ name }) => name !== thisBot())) return false;
  const newest = await Supportee.findOne().sort({ ticketId: -1 }).select('ticketId');
  const unknown = { bot: null, ticketId: { $gt: newest?.ticketId ?? 0 } };
  const foreign = await Promise.all(models.map((model) => model.exists(unknown)));
  if (foreign.some(Boolean)) return false;
  const [writers, users] = await Promise.all([
    TicketMessage.distinct('sender_id', { bot: null, sender: 'user' }),
    Supportee.distinct('userid'),
  ]);
  const known = new Set(users.map(String));
  return writers.every((writer) => known.has(String(writer)));
}

/**
 * Up to version 7.0.0 records did not name their bot. A bot that has the database to itself
 * takes them over. Otherwise they stay as they are, and no query finds them.
 */
export async function claimOldRecords(): Promise<void> {
  try {
    const models = [TicketMessage, AnalyticsEvent, InternalNote] as unknown as Array<mongoose.Model<OwnedRecord>>;
    const old = await Promise.all(models.map((model) => model.exists({ bot: null })));
    if (!old.some(Boolean)) return;
    if (!await isOnlyBot(models)) {
      log.info('Messages, notes and statistics from version 7.0.0 or earlier are not used, because they may ' +
        'belong to another bot in this database. They were not deleted.');
      return;
    }
    for (const model of models) await model.updateMany({ bot: null }, { $set: { bot: thisBot() } });
  } catch (err) {
    log.error('Could not check the records of earlier versions, so they are not used:', err);
  }
}

/** Methods **/

// Highest number handed out by this process; it may not be saved yet
let lastTicketId = 0;

export const getNextTicketId = async () => {
  const lastEntry = await Supportee.findOne()
    .sort({ ticketId: -1 })
    .select('ticketId');
  const dbMax = lastEntry?.ticketId || 0;
  // Use the higher of DB max or recovery baseline (from chat history scan) to prevent collisions on DB loss
  const baseline = Math.max(dbMax, cache.recoveryBaseline);
  // Users writing at the same moment must not get the same number: it is unique in the
  // database, so all but one of their messages would be lost
  lastTicketId = Math.max(baseline, lastTicketId) + 1;
  return lastTicketId;
};

export async function check(
  userid: string | number,
  category?: string | null,
): Promise<ISupportee[]> {
  try {
    const query: Record<string, unknown> = {
      $or: [{ userid: String(userid) }, { ticketId: userid }],
    };
    if (category) query.category = category;
    return await Supportee.find(query).lean<ISupportee[]>();
  } catch (err) {
    log.error('DB check error:', err);
    return [];
  }
}

export async function getTicketById(
  ticketId: string | number,
  category: string | null
): Promise<ISupportee | null> {
  const query: LooseFilter = {
    $or: [{ ticketId: ticketId }],
    ...(category ? { category } : { category: null }),
  };
  const result = await Supportee.findOne(query);
  return result as ISupportee | null;
};

/** Finds a ticket by its number, which is unique across all categories. */
export async function findTicket(ticketId: number): Promise<ISupportee | null> {
  return await Supportee.findOne({ ticketId }) as ISupportee | null;
}

/**
 * Notes that something happened in a ticket, so that auto_close_after_days leaves it open.
 * Everything a user writes and everything that reaches staff or the user must call this:
 * the conversation memory may be turned off and the statistics do not count everything.
 */
export async function touch(ticketId: number): Promise<void> {
  try {
    await Supportee.updateOne({ ticketId }, { $set: { last_activity_at: new Date() } });
  } catch (err) {
    log.error('DB touch error:', err);
  }
}

/** Remembers for whom the bot opened a private chat about a ticket. */
export async function addPrivateStaff(ticketId: number, staffId: string): Promise<void> {
  await Supportee.updateOne({ ticketId }, { $addToSet: { private_staff: staffId } });
}

export async function getTicketByInternalId (
  internalId: number
): Promise<ISupportee | null> {
  const query = {
    internalIds: { $elemMatch: { $eq: internalId } },
  };
  const result = await Supportee.findOne(query);
  return result as ISupportee | null;
}

export async function getTicketByUserId (
  userId: string | number,
  category: string | null
): Promise<ISupportee | null> {
  const query: LooseFilter = {
    $or: [{ userid: userId }],
    ...(category ? { category } : { category: null }),
  };
  // Newest ticket first: with ticket_per_message a user has several documents
  const result = await Supportee.findOne(query).sort({ ticketId: -1 });
  return result as ISupportee | null;
};

/**
 * Opens an additional ticket for a user without touching their existing ones
 * (ticket_per_message, #172). `add(..., 'open', ...)` replaces the user's document,
 * which would make every earlier ticket id unresolvable for staff replies.
 */
export const addNewTicket = async (
  userid: string | number,
  category: string | number | null,
  messenger: string,
): Promise<number> => {
  const ticketId = await getNextTicketId();
  const doc: mongoose.AnyObject = { userid, messenger, ticketId, status: 'open', category: category ?? null, last_activity_at: new Date() };
  await Supportee.create(doc);
  return ticketId;
};

/**
 * Bans the user of a ticket. The ticket keeps its number and category, so that staff find it
 * again to lift the ban.
 */
export async function ban(ticketId: number): Promise<void> {
  await Supportee.updateOne({ ticketId }, { $set: { status: 'banned' } });
}

export async function getByTicketId(
  ticketId: string,
): Promise<ISupportee | null> {
  try {
    const query: LooseFilter = { $or: [{ ticketId }] };
    return await Supportee.findOne(query) as ISupportee | null;
  } catch (err) {
    log.error('DB getByTicketId error:', err);
    return null;
  }
}

export async function checkBan(
  userid: string | number,
  messenger: string,
): Promise<ISupportee | null> {
  try {
    const query: LooseFilter = {
      messenger,
      $or: [{ userid: String(userid) }],
      status: 'banned',
    };
    return await Supportee.findOne(query) as ISupportee | null;
  } catch (err) {
    log.error('DB checkBan error:', err);
    return null;
  }
}

export const closeAll = async () => {
  await Supportee.updateMany({}, { $set: { status: 'closed' } });
};

export const reopen = async (userid: any, category: string, messenger: string) => {
  const query: LooseFilter = {
    messenger,
    $or: [{ userid: userid }, { ticketId: userid }],
    ...(category && { category }),
  };
  await Supportee.updateMany(query, { $set: { status: 'open', last_activity_at: new Date() } });
};

export const addIdAndName = async (
  ticketId: string | number,
  internalId: string,
  name: string | null,
) => {
  if (!internalId) {
    return null;
  }
  const internalIdNum = parseInt(internalId);
  const query: LooseFilter = {
    ticketId: ticketId,
  };
  const update = {
    $addToSet: { internalIds: internalIdNum },
    $set: { name },
  };
  return await Supportee.findOneAndUpdate(query, update, {
    returnDocument: 'after',
    upsert: true,
  });
};

export const add = async (
  userid: string | number,
  status: string,
  category: string | number | null,
  messenger: string
) => {
  let result;
  if (status === 'closed') {
    const query: LooseFilter = {
      messenger,
      $or: [{ userid: userid }, { ticketId: userid }],
      ...(category && { category }),
    };
    result = await Supportee.updateMany(query, { $set: { status: 'closed' } });
  } else if (status === 'open') {
    const ticketId = await getNextTicketId();
    const filter: LooseFilter = { messenger, userid };
    const doc: mongoose.AnyObject = { userid, messenger, ticketId, status, category, last_activity_at: new Date() };
    result = await Supportee.findOneAndReplace(
      filter,
      doc,
      { upsert: true }
    );
  }
  const writeResult = result as { modifiedCount?: number } | null | undefined;
  return writeResult?.modifiedCount ?? 0;
};

export async function open(
  category: string[] = [],
): Promise<ISupportee[]> {
  try {
    const query: Record<string, unknown> = {
      status: 'open',
    };
    if (category.length > 0) {
      query.category = { $in: category };
    } else {
      query.category = null;
    }
    return await Supportee.find(query).lean<ISupportee[]>();
  } catch (err) {
    log.error('DB open error:', err);
    return [];
  }
}

/**
 * All known, non-banned users that can receive a broadcast (#159).
 * Web chat visitors are excluded because their socket ids are transient.
 */
export async function getAllUsers(): Promise<Array<{ userid: string; messenger: string }>> {
  try {
    const docs = await Supportee.find({ status: { $ne: 'banned' } })
      .select('userid messenger')
      .lean();
    const seen = new Set<string>();
    const users: Array<{ userid: string; messenger: string }> = [];
    for (const doc of docs) {
      const userid = String(doc.userid ?? '');
      if (!userid || userid.startsWith('WEB')) continue;
      const key = `${doc.messenger}:${userid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      users.push({ userid, messenger: String(doc.messenger) });
    }
    return users;
  } catch (err) {
    log.error('DB getAllUsers error:', err);
    return [];
  }
}

// --- Ticket Message methods (conversation memory) ---

/** How many messages per ticket are kept (llm_memory_depth); 0 turns the memory off. */
const memoryDepth = (): number => cache.config.llm_memory_depth ?? 10;

export async function addTicketMessage(
  ticketId: number,
  sender: 'user' | 'staff' | 'ai',
  senderId: string,
  text: string,
  album?: string,
): Promise<void> {
  await touch(ticketId);
  try {
    const depth = memoryDepth();
    if (depth > 0) await new TicketMessage({ bot: thisBot(), ticketId, sender, sender_id: senderId, text, album }).save();
    // Keep only last N messages per ticket; when the memory was turned off, none
    const excess = await TicketMessage.find({ bot: thisBot(), ticketId })
      .sort({ timestamp: -1 })
      .skip(depth);
    if (excess.length > 0) {
      const ids = excess.map((m) => m._id);
      await TicketMessage.deleteMany({ _id: { $in: ids } });
    }
  } catch (err) {
    log.error('DB addTicketMessage error:', err);
  }
}

/**
 * Keeps an album of a user as one message, whose files arrive one by one. Not for calls
 * at the same time for one ticket.
 *
 * @param file - What to keep for a file when it is the first one of the album.
 * @param caption - The text of the file, if it has one.
 */
export async function addAlbumMessage(
  ticketId: number,
  senderId: string,
  album: string,
  file: string,
  caption: string,
): Promise<void> {
  if (memoryDepth() <= 0) return addTicketMessage(ticketId, 'user', senderId, file);
  try {
    const entry = await TicketMessage.findOne({ bot: thisBot(), ticketId, album });
    if (!entry) {
      await addTicketMessage(ticketId, 'user', senderId, `${file} ${caption}`.trim(), album);
    } else {
      await touch(ticketId);
      if (!caption) return;
      entry.text = `${entry.text} ${caption}`;
      await entry.save();
    }
  } catch (err) {
    log.error('DB addAlbumMessage error:', err);
  }
}

export async function getConversationHistory(
  ticketId: number,
  depth?: number,
): Promise<ITicketMessage[]> {
  const limit = depth ?? memoryDepth();
  // MongoDB takes a limit of 0 for no limit
  if (limit <= 0) return [];
  try {
    return await TicketMessage.find({ bot: thisBot(), ticketId })
      .sort({ timestamp: -1 })
      .limit(limit)
      .lean<ITicketMessage[]>();
  } catch (err) {
    log.error('DB getConversationHistory error:', err);
    return [];
  }
}

// --- Analytics Event methods ---

export async function recordAnalyticsEvent(
  type: string,
  ticketId: number,
  agentId: string | null = null,
  metadata: Record<string, any> = {},
): Promise<void> {
  try {
    const event = new AnalyticsEvent({ bot: thisBot(), type, ticketId, agent_id: agentId, metadata });
    await event.save();
  } catch (err) {
    log.error('DB recordAnalyticsEvent error:', err);
  }
}

/**
 * Whether a ticket has no user message yet, or none since it was closed.
 */
export async function isNewTicket(ticketId: number): Promise<boolean> {
  try {
    const last = await AnalyticsEvent.findOne({ bot: thisBot(), ticketId, type: { $in: ['ticket_created', 'ticket_closed'] } })
      .sort({ timestamp: -1, _id: -1 });
    return last?.type !== 'ticket_created';
  } catch (err) {
    log.error('DB isNewTicket error:', err);
    return false;
  }
}

/**
 * When something last happened in a ticket, or null when nothing is known. For tickets of
 * earlier versions, which did not note it, the memory and the statistics tell.
 */
export async function getLastActivity({ ticketId, last_activity_at: noted }: ISupportee): Promise<Date | null> {
  const newest = { timestamp: -1 } as const;
  const [message, event] = await Promise.all([
    TicketMessage.findOne({ bot: thisBot(), ticketId }).sort(newest),
    AnalyticsEvent.findOne({ bot: thisBot(), ticketId, type: { $in: ['ticket_created', 'staff_reply'] } }).sort(newest),
  ]);
  const latest = Math.max(noted?.getTime() ?? 0, message?.timestamp.getTime() ?? 0, event?.timestamp.getTime() ?? 0);
  return latest > 0 ? new Date(latest) : null;
}

export async function getAnalyticsEvents(
  type?: string,
  startDate?: Date,
  endDate?: Date,
): Promise<IAnalyticsEvent[]> {
  try {
    const query: Record<string, any> = { bot: thisBot() };
    if (type) query.type = type;
    if (startDate || endDate) {
      query.timestamp = {};
      if (startDate) query.timestamp.$gte = startDate;
      if (endDate) query.timestamp.$lte = endDate;
    }
    return await AnalyticsEvent.find(query)
      .sort({ timestamp: -1 })
      .lean<IAnalyticsEvent[]>();
  } catch (err) {
    log.error('DB getAnalyticsEvents error:', err);
    return [];
  }
}

// --- Internal Note methods ---

export async function addInternalNote(
  ticketId: number,
  authorId: string,
  text: string,
): Promise<void> {
  await touch(ticketId);
  try {
    const note = new InternalNote({ bot: thisBot(), ticketId, author_id: authorId, text });
    await note.save();
  } catch (err) {
    log.error('DB addInternalNote error:', err);
  }
}

export async function getInternalNotes(
  ticketId: number,
): Promise<IInternalNote[]> {
  try {
    return await InternalNote.find({ bot: thisBot(), ticketId })
      .sort({ timestamp: -1 })
      .lean<IInternalNote[]>();
  } catch (err) {
    log.error('DB getInternalNotes error:', err);
    return [];
  }
}

// --- Ticket assignment methods ---

export async function assignTicket(
  ticketId: number,
  agentTelegramId: string,
): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId },
      { $set: { assigned_to: agentTelegramId } },
    );
  } catch (err) {
    log.error('DB assignTicket error:', err);
  }
}

export async function unassignTicket(ticketId: number): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId },
      { $set: { assigned_to: null } },
    );
  } catch (err) {
    log.error('DB unassignTicket error:', err);
  }
}

// --- Tag methods ---

export async function addTags(ticketId: number, tags: string[]): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId },
      { $addToSet: { tags: { $each: tags } } },
    );
  } catch (err) {
    log.error('DB addTags error:', err);
  }
}

export async function removeTag(ticketId: number, tag: string): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId },
      { $pull: { tags: tag } },
    );
  } catch (err) {
    log.error('DB removeTag error:', err);
  }
}

// --- Priority methods ---

export async function setPriority(
  ticketId: number,
  priority: TicketPriority,
): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId },
      { $set: { priority } },
    );
  } catch (err) {
    log.error('DB setPriority error:', err);
  }
}

// --- Triage methods ---

export async function setTriageInfo(
  ticketId: number,
  category: string | null,
  summary: string | null,
  sentimentScore: number | null,
): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId },
      { $set: { triage_category: category, triage_summary: summary, sentiment_score: sentimentScore } },
    );
  } catch (err) {
    log.error('DB setTriageInfo error:', err);
  }
}

// --- Analytics timestamp methods ---

export async function setFirstResponseAt(ticketId: number): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId, first_response_at: null },
      { $set: { first_response_at: new Date() } },
    );
  } catch (err) {
    log.error('DB setFirstResponseAt error:', err);
  }
}

export async function setClosedAt(ticketId: number): Promise<void> {
  try {
    await Supportee.findOneAndUpdate(
      { ticketId },
      { $set: { closed_at: new Date() } },
    );
  } catch (err) {
    log.error('DB setClosedAt error:', err);
  }
}

// --- Open tickets with tag filter ---

export async function openByTag(
  tag: string,
  category: string[] = [],
): Promise<ISupportee[]> {
  try {
    const query: Record<string, unknown> = {
      status: 'open',
      tags: tag,
    };
    if (category.length > 0) {
      query.category = { $in: category };
    } else {
      query.category = null;
    }
    return await Supportee.find(query).lean<ISupportee[]>();
  } catch (err) {
    log.error('DB openByTag error:', err);
    return [];
  }
}

// --- CSAT methods ---

export async function recordCSAT(
  ticketId: number,
  rating: number,
  comment: string = '',
): Promise<void> {
  await recordAnalyticsEvent('csat.rated', ticketId, null, { rating, comment });
}
