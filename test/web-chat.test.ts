// Two visitors of the web chat who write at the same moment
const mockServer = { on: jest.fn() };
jest.mock('socket.io', () => ({ Server: jest.fn(() => mockServer) }));
jest.mock('http', () => ({ createServer: () => ({ listen: jest.fn() }) }));
jest.mock('express', () => () => ({ use: jest.fn(), get: jest.fn() }));
jest.mock('express-rate-limit', () => ({ __esModule: true, default: jest.fn() }));
jest.mock('../src/addons/telegram', () => ({ __esModule: true, default: {} }));
const mockSeen: string[] = [];
jest.mock('../src/text', () => ({
  // Like the real handler, waits for the database before it reads the message again
  ticketHandler: jest.fn(async (_bot, ctx) => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    mockSeen.push(`${ctx.message.from.id}/${ctx.message.chat.id}: ${ctx.message.text}`);
  }),
}));

import cache from '../src/cache';
import { ticketHandler } from '../src/text';
import { init } from '../src/addons/web';

it('keeps the messages of web chat visitors apart', async () => {
  cache.config.web_server = true;
  init({} as never);
  const connect = mockServer.on.mock.calls.find(([event]) => event === 'connection')[1];
  const visitor = (id: string) => {
    const handlers: Record<string, (msg: string) => void> = {};
    connect({ id, emit: jest.fn(), on: (event: string, handler: (msg: string) => void) => (handlers[event] = handler) });
    return (msg: string) => handlers.chat(msg);
  };
  const ann = visitor('a');
  const ben = visitor('b');
  ann('from Ann');
  ben('from Ben');
  ann('again Ann');
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(mockSeen).toEqual(['WEBa/WEBa: from Ann', 'WEBb/WEBb: from Ben', 'WEBa/WEBa: again Ann']);
  const sessions = (ticketHandler as jest.Mock).mock.calls.map(([, ctx]) => ctx.session);
  expect(sessions[0]).toBe(sessions[2]);
  expect(sessions[0]).not.toBe(sessions[1]);
});
