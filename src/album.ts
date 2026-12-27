import * as log from './logger';

/**
 * How long after a file of an album the next one may still arrive. Telegram delivers each
 * file as a message of its own and does not say how many there are.
 */
export const timing = { albumWait: 1000 };

const albums = new Map<string, { items: unknown[]; timer: NodeJS.Timeout }>();

/** Collects the files of an album and hands them over together once no more arrive. */
export function collectAlbum<T>(album: string, item: T, done: (items: T[]) => Promise<void>): void {
  const items = [...(albums.get(album)?.items ?? []), item] as T[];
  clearTimeout(albums.get(album)?.timer);
  const timer = setTimeout(() => {
    albums.delete(album);
    done(items).catch(log.error);
  }, timing.albumWait);
  albums.set(album, { items, timer });
}
