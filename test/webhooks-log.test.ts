// The addresses of webhooks may contain a secret, which must not end up in the log
jest.unmock('../src/logger');
const mockPost = jest.fn();
jest.mock('axios', () => ({ __esModule: true, default: { post: mockPost, create: jest.fn() } }));
import * as fancyLog from 'fancy-log';
import cache from '../src/cache';
import { sendWebhook } from '../src/webhooks';

const ADDRESS = 'https://user:SECRET1@hooks.example.com/services/SECRET2?token=SECRET3';
const logged = () => JSON.stringify([
  (fancyLog.info as unknown as jest.Mock).mock.calls, (fancyLog.error as unknown as jest.Mock).mock.calls,
]);

beforeEach(() => {
  jest.clearAllMocks();
  cache.config.webhooks = [{ url: ADDRESS, events: ['ticket.closed'] }] as never;
});

it.each([
  ['works', () => mockPost.mockResolvedValue({}), 'Sent ticket.closed to webhook 1 (hooks.example.com)'],
  ['fails', () => mockPost.mockRejectedValue(new Error(`connect to ${ADDRESS} failed`)), 'Could not send ticket.closed to webhook 1 (hooks.example.com)'],
])('logs only the host when a webhook %s', async (_result, prepare, expected) => {
  prepare();
  await sendWebhook('ticket.closed', 5);
  expect(mockPost).toHaveBeenCalledWith(ADDRESS, expect.anything(), expect.anything());
  expect(logged()).toContain(expected);
  expect(logged()).not.toContain('SECRET');
});

it('copes with an address that is none', async () => {
  cache.config.webhooks = [{ url: 'SECRET', events: ['ticket.closed'] }] as never;
  mockPost.mockRejectedValue(new Error('Invalid URL'));
  await sendWebhook('ticket.closed', 5);
  expect(logged()).toContain('webhook 1 (invalid address)');
  expect(logged()).not.toContain('SECRET');
});
