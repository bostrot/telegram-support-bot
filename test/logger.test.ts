// What ends up in the log when a messenger refuses a request
jest.unmock('../src/logger');
import * as fancyLog from 'fancy-log';
import { AxiosError } from 'axios';

const log = jest.requireActual('../src/logger');
const { GrammyError } = jest.requireActual('grammy');
const logged = () => JSON.stringify((fancyLog.error as unknown as jest.Mock).mock.calls);

describe('logger', () => {
  beforeEach(() => jest.clearAllMocks());

  it('keeps chat ids, names and captions of a failed Telegram request out of the log', () => {
    const err = new GrammyError(
      "Call to 'sendPhoto' failed!",
      { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' },
      'sendPhoto',
      { chat_id: 4711, photo: 'file-id', caption: 'Ticket from Cara: my address' },
    );
    log.error('Failed to send photo:', err);
    expect(logged()).toContain('Failed to send photo:');
    expect(logged()).toContain('403: Forbidden: bot was blocked by the user');
    for (const word of ['4711', 'file-id', 'Cara', 'address']) expect(logged()).not.toContain(word);
  });

  it('keeps the request of a failed HTTP call, with its access token, out of the log', () => {
    const { AxiosError: RealAxiosError } = jest.requireActual('axios') as { AxiosError: typeof AxiosError };
    const err = new RealAxiosError('Request failed with status code 401', 'ERR_BAD_REQUEST', {
      headers: { Authorization: 'Bearer token-1' }, data: '{"text":"hello from Cara"}',
    } as never, null, { status: 401 } as never);
    log.error('Error sending Slack message:', err);
    expect(logged()).toContain('Request failed with status code 401');
    expect(logged()).toContain('401 ERR_BAD_REQUEST');
    for (const word of ['token-1', 'Cara']) expect(logged()).not.toContain(word);
  });

  it.each([
    ["Bad Request: can't parse entities: Unsupported start tag \"cara\" at byte offset 4", "can't parse entities"],
    ['E11000 duplicate key error index: ticketId_1 dup key: { userid: "cara" }', 'ticketId_1'],
    ['Unexpected token \'c\', "cara wrote" is not valid JSON', 'is not valid JSON'],
  ])('drops what an error quotes: %s', (text, kept) => {
    log.error('Failed:', new Error(text));
    log.error(text);
    expect(logged()).toContain(kept);
    expect(logged()).not.toContain('cara');
  });

  it('still logs where an ordinary error happened', () => {
    log.error('Oops', new TypeError('x is undefined'));
    expect(logged()).toContain('TypeError: x is undefined');
    expect(logged()).toContain('logger.test.ts');
  });
});
