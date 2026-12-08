// Locations, contacts, polls, dice ... can't be forwarded to staff. Users used to get no
// reply at all; now they are told what to send instead (language.unsupportedMessage).
const mockReply = jest.fn().mockResolvedValue(undefined);

jest.mock('../src/middleware', () => ({ reply: mockReply }));
jest.mock('../src/cache', () => ({
  __esModule: true,
  default: { config: { language: {}, parse_mode: 'MarkdownV2' } },
}));

import cache from '../src/cache';
import { Context } from '../src/interfaces';
import { defaultLanguage, mergeLanguage } from '../src/language';
import { UNSUPPORTED_MESSAGE_FILTERS, handleUnsupportedMessage } from '../src/unsupported';

const makeCtx = (chatType: string, admin = false): Context =>
  ({
    chat: { id: '42', type: chatType },
    from: { id: '42' },
    message: { message_id: 1, location: { latitude: 0, longitude: 0 } },
    session: { admin },
  } as unknown as Context);

describe('unsupported message notice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    cache.config.language = mergeLanguage({});
  });

  it('tells a user in a private chat that the message could not be forwarded', async () => {
    await handleUnsupportedMessage(makeCtx('private'));
    expect(mockReply).toHaveBeenCalledTimes(1);
    // Plain text: the default contains "." and "'" which would break MarkdownV2
    expect(mockReply).toHaveBeenCalledWith(expect.anything(), defaultLanguage.unsupportedMessage, {});
  });

  it('uses the text from the config', async () => {
    cache.config.language = mergeLanguage({ unsupportedMessage: 'Text only, please' });
    await handleUnsupportedMessage(makeCtx('private'));
    expect(mockReply).toHaveBeenCalledWith(expect.anything(), 'Text only, please', {});
  });

  it("stays silent when unsupportedMessage is set to ''", async () => {
    cache.config.language = mergeLanguage({ unsupportedMessage: '' });
    await handleUnsupportedMessage(makeCtx('private'));
    expect(mockReply).not.toHaveBeenCalled();
  });

  it('stays silent in groups and the staff chat', async () => {
    await handleUnsupportedMessage(makeCtx('supergroup'));
    await handleUnsupportedMessage(makeCtx('group'));
    await handleUnsupportedMessage(makeCtx('private', true));
    expect(mockReply).not.toHaveBeenCalled();
  });

  it('only uses filter queries grammY accepts (an invalid one throws at startup)', () => {
    const { matchFilter } = jest.requireActual('grammy');
    for (const filter of UNSUPPORTED_MESSAGE_FILTERS) {
      expect(() => matchFilter(filter)).not.toThrow();
    }
    expect(UNSUPPORTED_MESSAGE_FILTERS).toEqual(expect.arrayContaining(['message:location', 'message:contact', 'message:poll', 'message:dice']));
  });
});

describe('unsupported message filters', () => {
  it('ignore edits, so a live location does not repeat the notice every few seconds', () => {
    const { matchFilter } = jest.requireActual('grammy');
    const matches = matchFilter(UNSUPPORTED_MESSAGE_FILTERS);
    const location = { latitude: 1, longitude: 2, live_period: 60 };
    const chat = { id: 42, type: 'private' };
    expect(matches({ update: { update_id: 1, message: { message_id: 1, date: 0, chat, location } } })).toBe(true);
    expect(matches({ update: { update_id: 2, edited_message: { message_id: 1, date: 0, chat, location } } })).toBe(false);
  });
});
