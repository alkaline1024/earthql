import { afterEach, expect, it, vi } from 'vitest';
import { AI_CONVERSATION_SCOPE, conversationTitle, mergeAiConversationScopes, readAiConversations, useAiConversations, type ChatTurn } from '../src/renderer/src/local-ai-conversations';

const message: ChatTurn = { id: 'turn-1', mode: 'draft', text: 'ยอดขาย\nเดือนนี้', modelId: 'qwen3-4b' };

afterEach(() => {
  useAiConversations.setState({ scopes: {}, saveError: false });
  vi.unstubAllGlobals();
});

it('keeps separately scoped conversations and preserves completed answers across reloads', () => {
  let saved = '';
  vi.stubGlobal('localStorage', { setItem: (_key: string, value: string) => { saved = value; } });
  const { append, update } = useAiConversations.getState();
  append('demand', 'first', message);
  useAiConversations.getState().setTitle('demand', 'first', 'ยอดขาย เดือนนี้');
  append('another-db', 'other', { ...message, text: 'ตารางอีกฐาน' });
  useAiConversations.getState().setTitle('another-db', 'other', 'ตารางอีกฐาน');
  append('demand', 'second', { ...message, text: 'สรุปยอดรวม' });
  useAiConversations.getState().setTitle('demand', 'second', 'สรุปยอดรวม');
  update('demand', 'first', message.id, { phase: 'done', answer: 'SELECT 1;' });
  append('demand', 'first', { ...message, id: 'follow-up', text: 'ถามต่อ' });
  update('demand', 'first', 'follow-up', { phase: 'running' });

  const restored = readAiConversations(saved);
  expect(restored.demand.map(({ id }) => id)).toEqual(['first', 'second']);
  expect(restored['another-db'].map(({ id }) => id)).toEqual(['other']);
  expect(conversationTitle(restored.demand[0])).toBe('ยอดขาย เดือนนี้');
  expect(restored.demand[0].turns.map(({ state }) => state)).toEqual([
    { phase: 'done', answer: 'SELECT 1;' },
    { phase: 'cancelled' },
  ]);
});

it('does not persist untitled conversations until the generated title is available', () => {
  let saved = '';
  vi.stubGlobal('localStorage', { setItem: (_key: string, value: string) => { saved = value; } });
  const { append, setTitle, update } = useAiConversations.getState();
  append('db', 'new', message);
  update('db', 'new', message.id, { phase: 'running' });
  expect(readAiConversations(saved).db).toEqual([]);
  expect(() => setTitle('db', 'new', '  ')).toThrow('title');
  setTitle('db', 'new', '  สรุปยอดขาย  ');
  expect(readAiConversations(saved).db[0]).toMatchObject({
    title: 'สรุปยอดขาย', turns: [{ state: { phase: 'cancelled' } }],
  });
  append('db', 'new', { ...message, id: 'next' });
  expect(readAiConversations(saved).db[0].title).toBe('สรุปยอดขาย');
});

it('restores legacy history without a title', () => {
  const restored = readAiConversations(JSON.stringify({
    db: [{ id: 'legacy', updatedAt: 1, turns: [{ ...message, state: { phase: 'done', answer: 'SELECT 1' } }] }],
  }));
  expect(restored.db[0].title).toBe('ยอดขาย เดือนนี้');
});

it('merges legacy tab scopes into one chronological workspace history without duplicates', () => {
  const turn = { ...message, state: { phase: 'done' as const, answer: 'SELECT 1' } };
  const merged = mergeAiConversationScopes({
    first: [{ id: 'same', title: 'old', updatedAt: 1, turns: [turn] }],
    second: [{ id: 'same', title: 'new', updatedAt: 3, turns: [turn] }, { id: 'other', updatedAt: 2, turns: [turn] }],
  });
  expect(merged[AI_CONVERSATION_SCOPE].map(({ id, title }) => [id, title])).toEqual([['same', 'new'], ['other', undefined]]);
});

it('persists the attached tab snapshot with its turn', () => {
  let saved = '';
  vi.stubGlobal('localStorage', { setItem: (_key: string, value: string) => { saved = value; } });
  useAiConversations.getState().append('workspace', 'chat', { ...message, attachment: { name: 'Query 1', content: 'select 1' } });
  useAiConversations.getState().setTitle('workspace', 'chat', 'Query');
  expect(readAiConversations(saved).workspace[0].turns[0].attachment).toEqual({ name: 'Query 1', content: 'select 1' });
});

it('keeps the session history available if local storage is full', () => {
  vi.stubGlobal('localStorage', { setItem: () => { throw new Error('Quota exceeded'); } });
  useAiConversations.getState().append('demand', 'first', message);
  const state = useAiConversations.getState();
  expect(state.saveError).toBe(true);
  expect(state.scopes.demand[0].turns[0].text).toBe(message.text);
});
