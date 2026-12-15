import { create } from 'zustand';
import { AI_ATTACHMENT_LIMIT, isLocalAiModelId, type LocalAiLanguage, type LocalAiModelId } from '../../shared/local-ai';

export interface ChatTurn {
  id: string;
  mode: 'draft' | 'discuss' | 'explain';
  text: string;
  modelId: LocalAiModelId;
  responseLanguage?: LocalAiLanguage;
  attachment?: { name: string; content: string };
}

export type TurnState =
  | { phase: 'queued' | 'running' | 'cancelling' | 'cancelled' }
  | { phase: 'done'; answer: string }
  | { phase: 'error'; message: string };

export type ConversationTurn = ChatTurn & { state: TurnState };

export interface AiConversation {
  id: string;
  title?: string;
  updatedAt: number;
  turns: ConversationTurn[];
}

type ConversationsByScope = Record<string, AiConversation[]>;
const STORAGE_KEY = 'earthql.localAi.conversations.v1';
export const EMPTY_CONVERSATIONS: AiConversation[] = [];
export const AI_CONVERSATION_SCOPE = 'workspace';

export function mergeAiConversationScopes(scopes: ConversationsByScope): ConversationsByScope {
  const conversations = new Map<string, AiConversation>();
  for (const entries of Object.values(scopes)) {
    for (const conversation of entries) {
      const previous = conversations.get(conversation.id);
      if (!previous || conversation.updatedAt > previous.updatedAt) conversations.set(conversation.id, conversation);
    }
  }
  return { [AI_CONVERSATION_SCOPE]: [...conversations.values()].sort((a, b) => b.updatedAt - a.updatedAt) };
}

export function readAiConversations(raw: string | null): ConversationsByScope {
  const value = JSON.parse(raw ?? '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).flatMap(([scope, conversations]) => {
    if (!Array.isArray(conversations)) return [];
    const valid: AiConversation[] = [];
    for (const conversation of conversations) {
      if (typeof conversation?.id !== 'string' || !Number.isFinite(conversation.updatedAt) ||
        Math.abs(conversation.updatedAt) > 8.64e15 ||
        !Array.isArray(conversation.turns)) continue;
      const turns: ConversationTurn[] = [];
      for (const turn of conversation.turns) {
        if (typeof turn?.id !== 'string' || typeof turn.text !== 'string' || !isLocalAiModelId(turn.modelId) ||
          !['draft', 'discuss', 'explain'].includes(turn.mode)) continue;
        const state = turn.state;
        const attachment = typeof turn.attachment?.name === 'string' && typeof turn.attachment?.content === 'string' &&
          turn.attachment.content.length <= AI_ATTACHMENT_LIMIT ? { name: turn.attachment.name, content: turn.attachment.content } : undefined;
        if (state?.phase === 'done' && typeof state.answer === 'string') turns.push({ ...turn, attachment, state });
        else if (state?.phase === 'error' && typeof state.message === 'string') turns.push({ ...turn, attachment, state });
        else turns.push({ ...turn, attachment, state: { phase: 'cancelled' } });
      }
      if (turns.length) {
        const title = typeof conversation.title === 'string' && conversation.title.trim() ? conversation.title.trim() : undefined;
        const restored = { id: conversation.id, title, updatedAt: conversation.updatedAt, turns };
        valid.push({ ...restored, title: title ?? conversationTitle(restored) });
      }
    }
    return [[scope, valid]];
  }));
}

export function conversationTitle(conversation: AiConversation): string {
  if (conversation.title) return conversation.title;
  const first = conversation.turns[0];
  if (first.mode === 'explain') return 'Explain selected SQL';
  const line = first.text.replace(/\s+/gu, ' ').trim();
  return line.length > 72 ? line.slice(0, 71) + '…' : line;
}

interface ConversationHistory {
  scopes: ConversationsByScope;
  saveError: boolean;
  append(scope: string, conversationId: string, turn: ChatTurn): void;
  setTitle(scope: string, conversationId: string, title: string): void;
  update(scope: string, conversationId: string, turnId: string, state: TurnState): void;
}

export const useAiConversations = create<ConversationHistory>((set, get) => {
  let scopes: ConversationsByScope = {};
  try { scopes = mergeAiConversationScopes(readAiConversations(localStorage.getItem(STORAGE_KEY))); } catch { /* Start with an empty history. */ }

  function save(scope: string, conversations: AiConversation[]) {
    const next = { ...get().scopes, [scope]: conversations };
    let saveError = false;
    const persisted = Object.fromEntries(Object.entries(next).map(([key, entries]) => [key, entries.filter(({ title }) => !!title)]));
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted)); } catch { saveError = true; }
    set({ scopes: next, saveError });
  }

  return {
    scopes,
    saveError: false,
    append(scope, conversationId, turn) {
      const previous = get().scopes[scope] ?? EMPTY_CONVERSATIONS;
      const existing = previous.find(({ id }) => id === conversationId);
      const updated = {
        id: conversationId, title: existing?.title, updatedAt: Date.now(),
        turns: [...(existing?.turns ?? []), { ...turn, state: { phase: 'queued' as const } }],
      };
      save(scope, [updated, ...previous.filter(({ id }) => id !== conversationId)]);
    },
    setTitle(scope, conversationId, title) {
      const previous = get().scopes[scope];
      const existing = previous?.find(({ id }) => id === conversationId);
      if (!existing || !previous) return;
      if (!title.trim()) throw new Error('Conversation title cannot be empty.');
      save(scope, previous.map((conversation) => conversation.id === conversationId ? { ...conversation, title: title.trim() } : conversation));
    },
    update(scope, conversationId, turnId, state) {
      const previous = get().scopes[scope];
      const existing = previous?.find(({ id }) => id === conversationId);
      if (!existing?.turns.some(({ id }) => id === turnId) || !previous) return;
      const updated = {
        ...existing, updatedAt: Date.now(),
        turns: existing.turns.map((turn) => turn.id === turnId ? { ...turn, state } : turn),
      };
      save(scope, [updated, ...previous.filter(({ id }) => id !== conversationId)]);
    },
  };
});
