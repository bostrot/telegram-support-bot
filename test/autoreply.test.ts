// Tests for keyword auto-replies: questions used to match case-sensitively only,
// so 'install' never answered "Install?". autoreply_ignore_case opts into
// case-insensitive matching; the default keeps the old behaviour.
const mockReply = jest.fn();

jest.mock('../src/middleware', () => ({
  sendMessage: jest.fn().mockResolvedValue(undefined),
  reply: mockReply,
  strictEscape: jest.fn((str) => str),
  buildInlineKeyboard: jest.fn().mockReturnValue([]),
}));

jest.mock('../src/addons/llm', () => ({
  getResponseFromLLM: jest.fn(),
}));

jest.mock('../src/db', () => ({
  getTicketByUserId: jest.fn().mockResolvedValue(null),
}));

jest.mock('../src/workflows', () => ({
  isWithinBusinessHours: jest.fn().mockReturnValue(true),
}));

import { chat, findAutoReply } from '../src/users';
import cache from '../src/cache';

const items = [
  { question: 'install', answer: 'See the wiki.' },
  { question: 'Are you sure?', answer: 'Yes.' },
];

describe('findAutoReply', () => {
  it('matches case-sensitively by default', () => {
    expect(findAutoReply('how do I install it', items, false)?.answer).toBe('See the wiki.');
    expect(findAutoReply('Install help?', items, false)).toBeUndefined();
    expect(findAutoReply('are you sure?', items, false)).toBeUndefined();
  });

  it('ignores case when enabled', () => {
    expect(findAutoReply('Install help?', items, true)?.answer).toBe('See the wiki.');
    expect(findAutoReply('HOW DO I INSTALL', items, true)?.answer).toBe('See the wiki.');
    expect(findAutoReply('are you sure?', items, true)?.answer).toBe('Yes.');
    expect(findAutoReply('Ünïcode ÄÖÜ', [{ question: 'äöü', answer: 'ok' }], true)?.answer).toBe('ok');
  });

  it('returns undefined when nothing matches and skips entries without a question', () => {
    expect(findAutoReply('hello', items, true)).toBeUndefined();
    expect(findAutoReply('anything', [{ question: undefined, answer: 'x' }], true)).toBeUndefined();
  });
});

describe('chat with autoreply_ignore_case', () => {
  const ctx = (text: string): any => ({
    message: { text, from: { id: 'u1', first_name: 'Ann', language_code: 'en' } },
    from: { id: 'u1' },
    session: { groupCategory: null, groupTag: '' },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(cache.config, {
      autoreply: items,
      clean_replies: true,
      use_llm: false,
      show_auto_replied: false,
    });
  });

  it('does not answer a capitalised keyword with the default setting', async () => {
    cache.config.autoreply_ignore_case = false;
    await chat(ctx('Install help?'), { id: 'u1' });
    expect(mockReply).not.toHaveBeenCalledWith(expect.anything(), 'See the wiki.');
  });

  it('answers a capitalised keyword when autoreply_ignore_case is true', async () => {
    cache.config.autoreply_ignore_case = true;
    await chat(ctx('Install help?'), { id: 'u1' });
    expect(mockReply).toHaveBeenCalledWith(expect.anything(), 'See the wiki.');
  });
});

// autoreply_whole_word: questions used to match anywhere inside a word, so
// 'install' also answered "uninstall" and "reinstalled".
describe('findAutoReply with whole-word matching', () => {
  it('still matches inside words by default (old behaviour)', () => {
    expect(findAutoReply('how do I uninstall it', items, false)?.answer).toBe('See the wiki.');
    expect(findAutoReply('I reinstalled it', items, false)?.answer).toBe('See the wiki.');
  });

  it('does not match a question that is only part of a word', () => {
    expect(findAutoReply('how do I uninstall it', items, false, true)).toBeUndefined();
    expect(findAutoReply('I reinstalled it', items, false, true)).toBeUndefined();
    expect(findAutoReply('install_log attached', items, false, true)).toBeUndefined();
    expect(findAutoReply('install2', items, false, true)).toBeUndefined();
  });

  it('matches the question as a whole word next to spaces, punctuation or the message edges', () => {
    expect(findAutoReply('install', items, false, true)?.answer).toBe('See the wiki.');
    expect(findAutoReply('how to install?', items, false, true)?.answer).toBe('See the wiki.');
    expect(findAutoReply('"install", please', items, false, true)?.answer).toBe('See the wiki.');
    expect(findAutoReply('re-install it', items, false, true)?.answer).toBe('See the wiki.');
  });

  it('matches phrases ending in punctuation', () => {
    expect(findAutoReply('Are you sure?', items, false, true)?.answer).toBe('Yes.');
    expect(findAutoReply('Hm. Are you sure?!', items, false, true)?.answer).toBe('Yes.');
  });

  it('combines with ignore case', () => {
    expect(findAutoReply('INSTALL help', items, true, true)?.answer).toBe('See the wiki.');
    expect(findAutoReply('UNINSTALL help', items, true, true)).toBeUndefined();
    expect(findAutoReply('INSTALL help', items, false, true)).toBeUndefined();
  });

  it('treats letters of other scripts and accents as part of a word', () => {
    const de = [{ question: 'Preis', answer: 'ok' }];
    expect(findAutoReply('Was ist der Preis?', de, false, true)?.answer).toBe('ok');
    expect(findAutoReply('Preisänderung', de, false, true)).toBeUndefined();
    expect(findAutoReply('ÄÖÜ', [{ question: 'äöü', answer: 'ok' }], true, true)?.answer).toBe('ok');
    expect(findAutoReply('xäöü', [{ question: 'äöü', answer: 'ok' }], true, true)).toBeUndefined();
  });

  it('treats regex characters in questions literally', () => {
    const q = [{ question: 'c++ (beta)', answer: 'ok' }];
    expect(findAutoReply('is c++ (beta) out', q, false, true)?.answer).toBe('ok');
    expect(findAutoReply('is cc (beta) out', q, false, true)).toBeUndefined();
  });
});

describe('chat with autoreply_whole_word', () => {
  const ctx = (text: string): any => ({
    message: { text, from: { id: 'u1', first_name: 'Ann', language_code: 'en' } },
    from: { id: 'u1' },
    session: { groupCategory: null, groupTag: '' },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(cache.config, {
      autoreply: items,
      autoreply_ignore_case: false,
      clean_replies: true,
      use_llm: false,
      show_auto_replied: false,
    });
  });

  afterAll(() => {
    cache.config.autoreply_whole_word = false;
  });

  it('answers "uninstall" with the install reply by default', async () => {
    cache.config.autoreply_whole_word = false;
    await chat(ctx('how do I uninstall?'), { id: 'u1' });
    expect(mockReply).toHaveBeenCalledWith(expect.anything(), 'See the wiki.');
  });

  it('does not answer "uninstall" with the install reply when autoreply_whole_word is true', async () => {
    cache.config.autoreply_whole_word = true;
    await chat(ctx('how do I uninstall?'), { id: 'u1' });
    expect(mockReply).not.toHaveBeenCalledWith(expect.anything(), 'See the wiki.');
  });

  it('still answers "install" when autoreply_whole_word is true', async () => {
    cache.config.autoreply_whole_word = true;
    await chat(ctx('how do I install?'), { id: 'u1' });
    expect(mockReply).toHaveBeenCalledWith(expect.anything(), 'See the wiki.');
  });
});

describe('per-entry ignore_case / whole_word', () => {
  const mixed = [
    { question: 'pay', answer: 'Card or bank transfer.', whole_word: true },
    { question: 'refund', answer: 'Refunds take 5 days.' },
  ];

  it('lets one entry match whole words while others still match inside words', () => {
    expect(findAutoReply('how do I pay?', mixed, false)?.answer).toBe('Card or bank transfer.');
    expect(findAutoReply('my payment failed', mixed, false)).toBeUndefined();
    expect(findAutoReply('where are my refunds', mixed, false)?.answer).toBe('Refunds take 5 days.');
  });

  it('lets an entry turn whole-word matching off when it is on globally', () => {
    const q = [{ question: 'refund', answer: 'ok', whole_word: false }];
    expect(findAutoReply('where are my refunds', q, false, true)?.answer).toBe('ok');
  });

  it('lets an entry ignore case, or keep it, independent of the global setting', () => {
    const loose = [{ question: 'install', answer: 'ok', ignore_case: true }];
    expect(findAutoReply('Install help?', loose, false)?.answer).toBe('ok');
    const strict = [{ question: 'API', answer: 'ok', ignore_case: false }];
    expect(findAutoReply('the api is down', strict, true)).toBeUndefined();
    expect(findAutoReply('the API is down', strict, true)?.answer).toBe('ok');
  });

  it('combines per-entry whole_word with per-entry ignore_case', () => {
    const q = [{ question: 'pay', answer: 'ok', whole_word: true, ignore_case: true }];
    expect(findAutoReply('PAY now', q, false)?.answer).toBe('ok');
    expect(findAutoReply('PAYMENT', q, false)).toBeUndefined();
  });

  it('falls back to the global setting for values that are not true or false', () => {
    const q: any = [{ question: 'pay', answer: 'ok', whole_word: 'yes', ignore_case: null }];
    expect(findAutoReply('payment', q, false)?.answer).toBe('ok');
    expect(findAutoReply('payment', q, false, true)).toBeUndefined();
    expect(findAutoReply('Pay', q, false)).toBeUndefined();
  });
});

describe('chat with a per-entry whole_word', () => {
  const ctx = (text: string): any => ({
    message: { text, from: { id: 'u1', first_name: 'Ann', language_code: 'en' } },
    from: { id: 'u1' },
    session: { groupCategory: null, groupTag: '' },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Object.assign(cache.config, {
      autoreply: [
        { question: 'pay', answer: 'Card or bank transfer.', whole_word: true },
        { question: 'refund', answer: 'Refunds take 5 days.' },
      ],
      autoreply_ignore_case: false,
      autoreply_whole_word: false,
      clean_replies: true,
      use_llm: false,
      show_auto_replied: false,
    });
  });

  it('does not answer "payment" with the pay reply', async () => {
    await chat(ctx('my payment failed'), { id: 'u1' });
    expect(mockReply).not.toHaveBeenCalledWith(expect.anything(), 'Card or bank transfer.');
  });

  it('still answers "refunds" with the refund reply', async () => {
    await chat(ctx('where are my refunds'), { id: 'u1' });
    expect(mockReply).toHaveBeenCalledWith(expect.anything(), 'Refunds take 5 days.');
  });
});
