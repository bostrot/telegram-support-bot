const mockCreate = jest.fn();
jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ chat: { completions: { create: mockCreate } } })),
}));

import * as fs from 'fs';
import { parse } from 'yaml';
import cache from '../src/cache';
import { DEFAULT_LLM_MODEL } from '../src/defaults';
import { getResponseFromLLM, getStaffAssistDraft, translateText } from '../src/addons/llm';
import { analyzeMessage } from '../src/triage';

const ctx = { message: { text: 'Hello, I need help' } } as any;
const calls: Array<[string, () => Promise<unknown>]> = [
  ['auto-reply', () => getResponseFromLLM(ctx)],
  ['staff draft', () => getStaffAssistDraft(ctx)],
  ['translation', () => translateText('Hallo')],
  ['triage', () => analyzeMessage('Hello')],
];

describe('model sent to the LLM API', () => {
  const originalConfig = { ...cache.config };

  beforeEach(() => {
    mockCreate.mockReset().mockResolvedValue({
      choices: [{ message: { content: '{"category":null,"priority":"low","summary":"x","sentimentScore":3}' } }],
    });
    Object.assign(cache.config, { auto_triage: true, translate_enabled: true });
  });

  afterAll(() => {
    cache.config = originalConfig;
  });

  describe.each(calls)('%s', (_name, call) => {
    it.each([
      ['the default when llm_model is not set', undefined, 'gpt-6-luna'],
      ['the default when llm_model is empty', '', 'gpt-6-luna'],
      ['a custom llm_model unchanged', 'my-local-model', 'my-local-model'],
    ])('uses %s', async (_case, configured, expected) => {
      cache.config.llm_model = configured as any;
      expect(await call()).not.toBeNull();
      expect(mockCreate).toHaveBeenCalledTimes(1);
      const request = mockCreate.mock.calls[0][0];
      expect(request.model).toBe(expected);
      // Other OpenAI-compatible servers may reject extra parameters.
      expect(Object.keys(request).sort()).toEqual(['messages', 'model']);
    });
  });

  it('matches the sample config, which points at OpenAI', () => {
    const sample = parse(fs.readFileSync('config/config-sample.yaml', 'utf8'));
    expect(sample.llm_base_url).toBe('https://api.openai.com/v1');
    expect(sample.llm_model).toBe(DEFAULT_LLM_MODEL);
  });
});
