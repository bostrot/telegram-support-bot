import cache from './cache';
import { Context } from './interfaces';

/**
 * - `first`: the first message of this sender within `spam_time`
 * - `ok`: below the limit
 * - `limit`: the message that exceeds `spam_cant_msg`; the sender is told once
 * - `blocked`: everything after that, until `spam_time` is over
 */
export type SpamVerdict = 'first' | 'ok' | 'limit' | 'blocked';

// Albums already counted, per sender: Telegram delivers each file of an album as a
// message of its own, but the user sent one.
const countedAlbums = new Map<string, Map<string, boolean>>();

/**
 * Counts a message against the spam limit of its sender (texts and files together).
 * The files of an album count once and share one verdict, so an album is never cut.
 */
export function countMessage(ctx: Context): SpamVerdict {
  const { spam_time: spamTime, spam_cant_msg: limit } = cache.config;
  const sender = String(ctx.message.from.id);
  const album = ctx.message.media_group_id;

  const allowed = album && countedAlbums.get(sender)?.get(album);
  if (typeof allowed === 'boolean') return allowed ? 'ok' : 'blocked';

  const sent = cache.ticketSent[sender];
  let verdict: SpamVerdict = 'blocked';
  if (sent === undefined) {
    verdict = 'first';
    cache.ticketSent[sender] = 0;
    countedAlbums.delete(sender);
    setTimeout(() => {
      delete cache.ticketSent[sender];
      countedAlbums.delete(sender);
    }, spamTime);
  } else if (sent <= limit) {
    verdict = sent < limit ? 'ok' : 'limit';
    cache.ticketSent[sender] = sent + 1;
  }

  if (album) {
    const albums = countedAlbums.get(sender) ?? new Map<string, boolean>();
    albums.set(album, verdict === 'first' || verdict === 'ok');
    countedAlbums.set(sender, albums);
  }
  return verdict;
}
