import { randomBytes, randomUUID } from 'crypto';
import type { AppError, DraftPreview, Result, TicketDraft, TicketDraftFields, TicketResult } from '../shared/types';
import { buildCreateTicketArgs, describeCommand } from './azure';
import { validateDraftFields } from './validation';

export interface TicketBackend {
  createTicket(fields: TicketDraftFields, ticketName: string): Promise<Result<TicketResult>>;
  showTicket(ticketName: string, subscriptionId: string): Promise<Result<TicketResult | undefined>>;
}

/** Shows the final confirmation to the user. Must be implemented in the main process (native dialog). */
export type ConfirmSubmit = (preview: DraftPreview) => Promise<boolean>;

const UNCERTAIN_KINDS = new Set(['timeout', 'cancelled', 'uncertain', 'network', 'unknown']);

/** A create failure is "uncertain" unless Azure clearly rejected the request. */
export function isUncertainFailure(error: AppError): boolean {
  if (error.kind === 'unknown' && /\b(BadRequest|Conflict|Invalid\w*|ValidationError|argument|required)\b/i.test(error.message)) {
    return false;
  }
  return UNCERTAIN_KINDS.has(error.kind);
}

export function newTicketName(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return `desktop-${stamp}-${randomBytes(3).toString('hex')}`;
}

function err(kind: AppError['kind'], message: string, hint?: string): { ok: false; error: AppError } {
  return { ok: false, error: { kind, message, hint } };
}

function clone(draft: TicketDraft): TicketDraft {
  return JSON.parse(JSON.stringify(draft)) as TicketDraft;
}

/**
 * Owns ticket drafts. Enforces optimistic revisions, single in-flight submission, a main-process
 * confirmation and the "uncertain" state that forbids automatic retries.
 */
export class DraftManager {
  private readonly drafts = new Map<string, TicketDraft>();
  private readonly submitting = new Set<string>();

  constructor(
    private readonly backend: TicketBackend,
    private readonly subscriptionName: (id: string) => string,
    private readonly onChange: (draft: TicketDraft) => void = () => undefined,
  ) {}

  create(sessionId: string, fields: TicketDraftFields): TicketDraft {
    const draft: TicketDraft = {
      id: randomUUID(),
      sessionId,
      revision: 1,
      ticketName: newTicketName(),
      fields,
      status: 'editing',
      problems: validateDraftFields(fields),
    };
    this.drafts.set(draft.id, draft);
    return clone(draft);
  }

  get(id: string): Result<TicketDraft> {
    const draft = this.drafts.get(id);
    return draft ? { ok: true, value: clone(draft) } : err('not-found', '草稿不存在。');
  }

  isLocked(id: string): boolean {
    const draft = this.drafts.get(id);
    return !!draft && (draft.status === 'submitting' || draft.status === 'uncertain' || this.submitting.has(id));
  }

  update(id: string, revision: number, fields: TicketDraftFields): Result<TicketDraft> {
    const draft = this.drafts.get(id);
    if (!draft) return err('not-found', '草稿不存在。');
    if (draft.status !== 'editing' && draft.status !== 'failed') {
      return err('conflict', '当前状态下不能修改草稿。', draft.status === 'uncertain' ? '请先查询工单状态。' : undefined);
    }
    if (draft.revision !== revision) return err('conflict', '草稿已被更新，请刷新后再编辑。');
    draft.fields = fields;
    draft.revision += 1;
    draft.problems = validateDraftFields(fields);
    draft.status = 'editing';
    draft.lastError = undefined;
    this.onChange(draft);
    return { ok: true, value: clone(draft) };
  }

  preview(id: string): Result<DraftPreview> {
    const draft = this.drafts.get(id);
    if (!draft) return err('not-found', '草稿不存在。');
    const args = buildCreateTicketArgs(draft.fields, draft.ticketName);
    return {
      ok: true,
      value: {
        draftId: draft.id,
        revision: draft.revision,
        ticketName: draft.ticketName,
        subscriptionName: this.subscriptionName(draft.fields.subscriptionId),
        fields: JSON.parse(JSON.stringify(draft.fields)),
        command: describeCommand(args),
        problems: [...draft.problems],
      },
    };
  }

  async submit(id: string, revision: number, confirm: ConfirmSubmit): Promise<Result<TicketDraft>> {
    const draft = this.drafts.get(id);
    if (!draft) return err('not-found', '草稿不存在。');
    if (this.submitting.has(id) || draft.status === 'submitting') return err('conflict', '工单正在提交中，请勿重复提交。');
    if (draft.status === 'created') return err('conflict', '该草稿已创建工单。');
    if (draft.status === 'uncertain') return err('uncertain', '上次提交结果未知，不能自动重试。', '请先使用“查询工单状态”确认。');
    if (draft.revision !== revision) return err('conflict', '草稿已变化，请重新预览后再提交。');
    draft.problems = validateDraftFields(draft.fields);
    if (draft.problems.length > 0) return err('invalid-input', '草稿未通过校验。', draft.problems.join('\n'));

    this.submitting.add(id);
    try {
      const preview = this.preview(id);
      if (!preview.ok) return preview;
      const confirmed = await confirm(preview.value);
      if (!confirmed) return err('cancelled', '已取消提交，草稿保持不变。');
      if (draft.revision !== revision) return err('conflict', '确认期间草稿发生变化，请重新提交。');

      draft.status = 'submitting';
      draft.lastError = undefined;
      this.onChange(draft);
      const result = await this.backend.createTicket(draft.fields, draft.ticketName);
      if (result.ok) {
        draft.status = 'created';
        draft.result = result.value;
      } else {
        draft.status = isUncertainFailure(result.error) ? 'uncertain' : 'failed';
        draft.lastError = result.error;
      }
      this.onChange(draft);
      return { ok: true, value: clone(draft) };
    } finally {
      this.submitting.delete(id);
    }
  }

  async checkStatus(id: string): Promise<Result<TicketDraft>> {
    const draft = this.drafts.get(id);
    if (!draft) return err('not-found', '草稿不存在。');
    if (draft.status === 'submitting') return err('conflict', '工单仍在提交中。');
    if (draft.status === 'editing') return err('conflict', '草稿尚未提交。');
    const result = await this.backend.showTicket(draft.ticketName, draft.fields.subscriptionId);
    if (!result.ok) return result;
    if (result.value) {
      draft.status = 'created';
      draft.result = result.value;
      draft.lastError = undefined;
    } else if (draft.status === 'uncertain' || draft.status === 'failed') {
      draft.status = 'failed';
      draft.lastError = { kind: 'not-found', message: 'Azure 中未找到该工单，可检查后重新提交。' };
    }
    this.onChange(draft);
    return { ok: true, value: clone(draft) };
  }
}
