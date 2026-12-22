import { randomUUID } from 'crypto';
import type { ChatMessage, ResourceSummary, SessionDetail, SessionSummary } from '../shared/types';

export interface SessionState {
  id: string;
  title: string;
  createdAt: number;
  messages: ChatMessage[];
  busy: boolean;
  step?: string;
  /** Incremented for every new request and on cancel; results from older generations are discarded. */
  generation: number;
  controller?: AbortController;
  selectedResource?: ResourceSummary;
  lastSearch: ResourceSummary[];
  draftId?: string;
}

export interface Operation {
  generation: number;
  signal: AbortSignal;
}

/** In-memory session store. Sessions are intentionally not persisted in the MVP. */
export class SessionStore {
  private readonly sessions = new Map<string, SessionState>();

  constructor(private readonly notify: (summary: SessionSummary) => void = () => undefined) {}

  create(): SessionState {
    const state: SessionState = {
      id: randomUUID(),
      title: '新会话',
      createdAt: Date.now(),
      messages: [],
      busy: false,
      generation: 0,
      lastSearch: [],
    };
    this.sessions.set(state.id, state);
    return state;
  }

  get(id: string): SessionState | undefined {
    return this.sessions.get(id);
  }

  list(): SessionSummary[] {
    return [...this.sessions.values()].sort((a, b) => b.createdAt - a.createdAt).map((s) => this.summary(s));
  }

  summary(state: SessionState): SessionSummary {
    return { id: state.id, title: state.title, createdAt: state.createdAt, busy: state.busy, step: state.step };
  }

  detail(state: SessionState): SessionDetail {
    return {
      ...this.summary(state),
      messages: state.messages.map((m) => ({ ...m })),
      selectedResource: state.selectedResource,
      draftId: state.draftId,
    };
  }

  /** Starts a cancellable operation. Returns undefined if the session is already busy. */
  begin(state: SessionState, step: string): Operation | undefined {
    if (state.busy) return undefined;
    state.generation += 1;
    state.controller = new AbortController();
    state.busy = true;
    state.step = step;
    this.notify(this.summary(state));
    return { generation: state.generation, signal: state.controller.signal };
  }

  setStep(state: SessionState, op: Operation, step: string): void {
    if (!this.isCurrent(state, op)) return;
    state.step = step;
    this.notify(this.summary(state));
  }

  isCurrent(state: SessionState, op: Operation): boolean {
    return state.generation === op.generation && !op.signal.aborted;
  }

  end(state: SessionState, op: Operation): void {
    if (state.generation !== op.generation) return;
    state.busy = false;
    state.step = undefined;
    state.controller = undefined;
    this.notify(this.summary(state));
  }

  cancel(state: SessionState): boolean {
    if (!state.busy) return false;
    state.controller?.abort();
    state.generation += 1;
    state.busy = false;
    state.step = undefined;
    state.controller = undefined;
    this.notify(this.summary(state));
    return true;
  }

  addMessage(state: SessionState, message: Omit<ChatMessage, 'id' | 'createdAt'>): ChatMessage {
    const full: ChatMessage = { ...message, id: randomUUID(), createdAt: Date.now() };
    state.messages.push(full);
    if (state.title === '新会话' && message.role === 'user') {
      state.title = message.text.replace(/\s+/g, ' ').slice(0, 40);
      this.notify(this.summary(state));
    }
    return full;
  }
}
