import type {
  AppError,
  CheckItem,
  ClassificationOption,
  DraftPreview,
  EnvCheck,
  ResourceSummary,
  Result,
  ServiceOption,
  SessionDetail,
  SessionSummary,
  Settings,
  Subscription,
  SubscriptionSearchStatus,
  TicketDraft,
  TicketDraftFields,
} from '../shared/types';
import type { AzureCli } from './azure';
import type { Catalog } from './catalog';
import { type ConfirmSubmit, DraftManager } from './drafts';
import { redact } from './exec';
import { extractJsonObject } from './model';
import { type SessionState, SessionStore } from './sessions';
import type { SettingsStore } from './settings';
import { DEFAULT_CONTACT, GUID, isValidEmail } from './validation';

export interface TextModel {
  complete(prompt: string, signal?: AbortSignal): Promise<Result<string>>;
}

export interface ServiceDeps {
  azure: AzureCli;
  catalog: Catalog;
  settings: SettingsStore;
  model: () => TextModel;
  modelCheck: () => Promise<CheckItem>;
  confirmSubmit: ConfirmSubmit;
  notifySession: (summary: SessionSummary) => void;
}

const RESOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._()-]{0,259}$/;
const MAX_MESSAGE = 8000;

function fail<T>(kind: AppError['kind'], message: string, hint?: string): Result<T> {
  return { ok: false, error: { kind, message, hint } };
}

/** Orchestrates sessions, read-only Azure queries, the model and ticket drafts for the IPC layer. */
export class SupportService {
  readonly sessions: SessionStore;
  readonly drafts: DraftManager;
  private subscriptions: Subscription[] = [];
  private selectedSubscriptionId?: string;
  private accountUser = '';

  constructor(private readonly deps: ServiceDeps) {
    this.sessions = new SessionStore(deps.notifySession);
    this.drafts = new DraftManager(deps.azure, (id) => this.subscriptionName(id));
  }

  private subscriptionName(id: string): string {
    return this.subscriptions.find((s) => s.id.toLowerCase() === id.toLowerCase())?.name ?? id;
  }

  private session(id: unknown): SessionState | undefined {
    return typeof id === 'string' ? this.sessions.get(id) : undefined;
  }

  private selectedSubscription(): Subscription | undefined {
    return this.subscriptions.find((s) => s.id === this.selectedSubscriptionId);
  }

  // ---- Environment -------------------------------------------------------------------------

  async checkEnvironment(): Promise<Result<EnvCheck>> {
    const settings = this.deps.settings.get();
    const modelPromise: Promise<CheckItem> =
      settings.modelProvider === 'none' ? Promise.resolve({ ok: true, detail: '未启用模型（仅规则生成草稿）' }) : this.deps.modelCheck();

    const result: EnvCheck = {
      azCli: { ok: false },
      supportExtension: { ok: false },
      login: { ok: false },
      model: { ok: false, provider: settings.modelProvider },
      subscriptions: [],
    };
    const version = await this.deps.azure.version();
    if (!version.ok) {
      result.azCli = { ok: false, error: version.error };
      result.supportExtension = { ok: false, detail: '需要先安装 Azure CLI' };
      result.login = { ok: false, detail: '需要先安装 Azure CLI' };
    } else {
      result.azCli = { ok: true, detail: `Azure CLI ${version.value.cli}` };
      const support = version.value.extensions.support;
      result.supportExtension = support
        ? { ok: true, detail: `support ${support}` }
        : {
            ok: false,
            error: { kind: 'missing-extension', message: '未安装 support 扩展。', hint: '请在终端运行：az extension add --name support' },
          };
      const account = await this.deps.azure.accountShow();
      if (!account.ok) {
        result.login = { ok: false, error: account.error };
      } else {
        this.accountUser = account.value.user;
        result.login = { ok: true, detail: '已登录 Azure CLI' };
        const subs = await this.deps.azure.listSubscriptions();
        if (subs.ok) {
          this.subscriptions = subs.value;
          if (!this.selectedSubscriptionId || !this.subscriptions.some((s) => s.id === this.selectedSubscriptionId)) {
            this.selectedSubscriptionId = this.subscriptions.find((s) => s.isDefault)?.id ?? this.subscriptions[0]?.id;
          }
        } else {
          result.login = { ok: false, error: subs.error };
        }
      }
    }
    result.subscriptions = this.subscriptions;
    result.selectedSubscriptionId = this.selectedSubscriptionId;
    result.model = { ...(await modelPromise), provider: settings.modelProvider };
    return { ok: true, value: result };
  }

  /** Selection is kept in app memory only; the global `az account` default is never changed. */
  selectSubscription(id: unknown): Result<string> {
    if (typeof id !== 'string' || !GUID.test(id)) return fail('invalid-input', '订阅 ID 无效。');
    const sub = this.subscriptions.find((s) => s.id.toLowerCase() === id.toLowerCase());
    if (!sub) return fail('not-found', '当前身份不可见该订阅，请先检查环境。');
    this.selectedSubscriptionId = sub.id;
    return { ok: true, value: sub.id };
  }

  // ---- Sessions ----------------------------------------------------------------------------

  createSession(): Result<SessionDetail> {
    return { ok: true, value: this.sessions.detail(this.sessions.create()) };
  }

  listSessions(): Result<SessionSummary[]> {
    return { ok: true, value: this.sessions.list() };
  }

  getSession(id: unknown): Result<SessionDetail> {
    const state = this.session(id);
    return state ? { ok: true, value: this.sessions.detail(state) } : fail('not-found', '会话不存在。');
  }

  cancel(id: unknown): Result<SessionDetail> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    if (this.sessions.cancel(state)) this.sessions.addMessage(state, { role: 'error', text: '已取消当前请求。' });
    return { ok: true, value: this.sessions.detail(state) };
  }

  setMessageIncluded(id: unknown, messageId: unknown, included: unknown): Result<SessionDetail> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    if (typeof included !== 'boolean') return fail('invalid-input', '参数无效。');
    const message = state.messages.find((m) => m.id === messageId);
    if (!message || message.role !== 'tool') return fail('invalid-input', '只能调整工具结果是否发送给模型。');
    message.includeInModel = included;
    return { ok: true, value: this.sessions.detail(state) };
  }

  removeMessage(id: unknown, messageId: unknown): Result<SessionDetail> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    if (state.busy) return fail('conflict', '会话正在处理请求，请稍后再试。');
    const index = state.messages.findIndex((m) => m.id === messageId);
    if (index < 0) return fail('not-found', '消息不存在。');
    state.messages.splice(index, 1);
    return { ok: true, value: this.sessions.detail(state) };
  }

  private buildChatPrompt(state: SessionState, settings: Settings): string {
    const language = settings.language === 'en' ? 'English' : '简体中文';
    const context: string[] = [];
    const sub = this.selectedSubscription();
    if (sub) context.push(`当前订阅: ${sub.name} (${sub.id})`);
    if (state.selectedResource) {
      const r = state.selectedResource;
      context.push(`已选资源: ${r.name} | ${r.type} | 资源组 ${r.resourceGroup} | ${r.location} | ${r.id}`);
    }
    const transcript = state.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant' || (m.role === 'tool' && m.includeInModel !== false))
      .slice(-30)
      .map((m) => {
        const label = m.role === 'user' ? '用户' : m.role === 'assistant' ? '助手' : `工具结果(${m.source?.operation ?? 'azure'})`;
        return `### ${label}\n${m.text}`;
      })
      .join('\n\n');
    return [
      '你是 Azure 技术支持桌面应用中的诊断助手。',
      '规则：只能基于下面提供的上下文和通用 Azure 知识回答；你不能执行任何命令或访问任何资源。',
      '如果需要资源信息，请提示用户使用应用中的“搜索资源”或“查询活动日志”按钮；如果需要创建工单，请提示用户点击“生成工单草稿”。',
      '不要编造资源 ID、订阅、工单号或查询结果。',
      `请使用${language}回答，简洁、分步骤。`,
      '',
      '## 上下文',
      context.join('\n') || '（无）',
      '',
      '## 对话',
      transcript,
    ].join('\n');
  }

  async sendMessage(id: unknown, text: unknown): Promise<Result<SessionDetail>> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    if (typeof text !== 'string' || !text.trim()) return fail('invalid-input', '消息不能为空。');
    if (text.length > MAX_MESSAGE) return fail('invalid-input', `消息不能超过 ${MAX_MESSAGE} 个字符。`);
    if (state.busy) return fail('conflict', '会话正在处理请求，可先取消。');

    this.sessions.addMessage(state, { role: 'user', text: text.trim() });
    const settings = this.deps.settings.get();
    if (settings.modelProvider === 'none') {
      this.sessions.addMessage(state, {
        role: 'assistant',
        text: '当前未启用模型。可以使用“搜索资源”“查询活动日志”收集信息，然后点击“生成工单草稿”。',
      });
      return { ok: true, value: this.sessions.detail(state) };
    }

    const op = this.sessions.begin(state, '等待模型回复');
    if (!op) return fail('conflict', '会话正在处理请求。');
    try {
      const answer = await this.deps.model().complete(this.buildChatPrompt(state, settings), op.signal);
      if (!this.sessions.isCurrent(state, op)) return { ok: true, value: this.sessions.detail(state) };
      if (answer.ok) {
        this.sessions.addMessage(state, { role: 'assistant', text: answer.value });
      } else {
        this.sessions.addMessage(state, { role: 'error', text: formatError(answer.error) });
      }
    } finally {
      this.sessions.end(state, op);
    }
    return { ok: true, value: this.sessions.detail(state) };
  }

  // ---- Azure read-only queries -------------------------------------------------------------

  async searchResources(id: unknown, name: unknown, allSubscriptions: unknown): Promise<Result<SessionDetail>> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    if (typeof name !== 'string' || !RESOURCE_NAME.test(name.trim())) {
      return fail('invalid-input', '资源名称无效。', '仅支持字母、数字和 . _ ( ) -，长度不超过 260。');
    }
    const resourceName = name.trim();
    const current = this.selectedSubscription();
    if (!current && allSubscriptions !== true) return fail('invalid-input', '请先选择订阅。');
    const op = this.sessions.begin(state, `搜索资源 ${resourceName}`);
    if (!op) return fail('conflict', '会话正在处理请求，可先取消。');
    try {
      const searched: SubscriptionSearchStatus[] = [];
      const matches: ResourceSummary[] = [];
      const searchIn = async (subs: Subscription[]) => {
        for (const sub of subs) {
          if (!this.sessions.isCurrent(state, op)) return;
          this.sessions.setStep(state, op, `搜索资源：${sub.name}`);
          const result = await this.deps.azure.findResources(resourceName, sub, op.signal);
          if (result.ok) {
            matches.push(...result.value);
            searched.push({ id: sub.id, name: sub.name, matchCount: result.value.length });
          } else {
            searched.push({ id: sub.id, name: sub.name, matchCount: 0, error: result.error });
          }
        }
      };
      const enabled = this.subscriptions.filter((s) => s.state === 'Enabled' || !s.state);
      if (allSubscriptions === true) {
        await searchIn(enabled);
      } else if (current) {
        await searchIn([current]);
        if (matches.length === 0) await searchIn(enabled.filter((s) => s.id !== current.id));
      }
      if (!this.sessions.isCurrent(state, op)) return { ok: true, value: this.sessions.detail(state) };

      state.lastSearch = matches;
      const lines = searched.map(
        (s) => `- ${s.name}: ${s.error ? `失败（${s.error.message}）` : `${s.matchCount} 个匹配`}`,
      );
      let summary: string;
      if (matches.length === 0) {
        summary = `未在已搜索的订阅中找到名为 “${resourceName}” 的资源。可以检查名称，或在不指定资源的情况下生成服务级工单。`;
      } else if (matches.length === 1) {
        state.selectedResource = matches[0];
        summary = `找到 1 个匹配资源，已选中：${matches[0].id}`;
      } else {
        summary = `找到 ${matches.length} 个同名资源，请在下方选择一个。`;
      }
      this.sessions.addMessage(state, {
        role: 'tool',
        text: `${summary}\n${lines.join('\n')}`,
        includeInModel: true,
        matches,
        source: { operation: 'az resource list', subscriptionId: current?.id, subscriptionName: current?.name },
      });
    } finally {
      this.sessions.end(state, op);
    }
    return { ok: true, value: this.sessions.detail(state) };
  }

  selectResource(id: unknown, resourceId: unknown): Result<SessionDetail> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    const match = state.lastSearch.find((r) => r.id === resourceId);
    if (!match) return fail('invalid-input', '只能选择最近一次搜索结果中的资源。');
    state.selectedResource = match;
    this.sessions.addMessage(state, {
      role: 'tool',
      text: `已选择资源：${match.name}（${match.type}，${match.subscriptionName}）\n${match.id}`,
      includeInModel: true,
      source: { operation: 'select resource', subscriptionId: match.subscriptionId, subscriptionName: match.subscriptionName },
    });
    return { ok: true, value: this.sessions.detail(state) };
  }

  async queryActivityLog(id: unknown): Promise<Result<SessionDetail>> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    const resource = state.selectedResource;
    if (!resource) return fail('invalid-input', '请先搜索并选择资源。');
    const op = this.sessions.begin(state, '查询活动日志');
    if (!op) return fail('conflict', '会话正在处理请求，可先取消。');
    try {
      const result = await this.deps.azure.activityLog(resource.id, resource.subscriptionId, op.signal);
      if (!this.sessions.isCurrent(state, op)) return { ok: true, value: this.sessions.detail(state) };
      if (result.ok) {
        this.sessions.addMessage(state, {
          role: 'tool',
          text: `${resource.name}：\n${result.value}`,
          includeInModel: true,
          source: { operation: 'az monitor activity-log list', subscriptionId: resource.subscriptionId, subscriptionName: resource.subscriptionName },
        });
      } else {
        this.sessions.addMessage(state, { role: 'error', text: formatError(result.error) });
      }
    } finally {
      this.sessions.end(state, op);
    }
    return { ok: true, value: this.sessions.detail(state) };
  }

  // ---- Catalog -----------------------------------------------------------------------------

  listServices(): Promise<Result<ServiceOption[]>> {
    return this.deps.catalog.listServices();
  }

  listClassifications(serviceId: unknown): Promise<Result<ClassificationOption[]>> {
    if (typeof serviceId !== 'string') return Promise.resolve(fail('invalid-input', '服务 ID 无效。'));
    return this.deps.catalog.listClassifications(serviceId);
  }

  // ---- Drafts ------------------------------------------------------------------------------

  async generateDraft(id: unknown): Promise<Result<TicketDraft>> {
    const state = this.session(id);
    if (!state) return fail('not-found', '会话不存在。');
    if (state.draftId && this.drafts.isLocked(state.draftId)) {
      return fail('conflict', '当前草稿正在提交或结果未知，不能重新生成。');
    }
    const userText = state.messages.filter((m) => m.role === 'user').map((m) => m.text);
    if (userText.length === 0) return fail('invalid-input', '请先描述遇到的问题。');
    const op = this.sessions.begin(state, '生成工单草稿');
    if (!op) return fail('conflict', '会话正在处理请求，可先取消。');
    try {
      const settings = this.deps.settings.get();
      const resource = state.selectedResource;
      const fields = this.baseFields(state, settings, userText);
      let serviceKeywords: string[] = [];
      let classificationKeywords: string[] = userText.join(' ').split(/[^A-Za-z0-9\u4e00-\u9fa5]+/).filter((w) => w.length >= 3);

      if (settings.modelProvider === 'claude-code') {
        this.sessions.setStep(state, op, '模型整理工单内容');
        const answer = await this.deps.model().complete(this.buildDraftPrompt(state, settings), op.signal);
        if (!this.sessions.isCurrent(state, op)) return fail('cancelled', '已取消。');
        const parsed = answer.ok ? extractJsonObject(answer.value) : undefined;
        if (parsed) {
          if (typeof parsed.title === 'string' && parsed.title.trim()) fields.title = parsed.title.trim().slice(0, 200);
          if (typeof parsed.description === 'string' && parsed.description.trim()) {
            fields.description = this.appendResourceContext(parsed.description.trim(), resource).slice(0, 5000);
          }
          const words = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
          serviceKeywords = words(parsed.serviceKeywords);
          classificationKeywords = words(parsed.classificationKeywords).concat(classificationKeywords);
        } else {
          const reason = answer.ok ? '模型输出不是有效 JSON' : formatError(answer.error);
          this.sessions.addMessage(state, { role: 'error', text: `模型未能生成草稿内容，已改用规则生成，请手动检查。\n${reason}` });
        }
      }

      this.sessions.setStep(state, op, '匹配服务与问题分类');
      const services = await this.deps.catalog.listServices();
      let service = resource ? await this.deps.catalog.serviceForResourceType(resource.type) : undefined;
      if (!service && services.ok) service = await this.deps.catalog.matchByKeywords(services.value, serviceKeywords);
      if (service) {
        fields.serviceId = service.id;
        fields.serviceName = service.displayName;
        const classes = await this.deps.catalog.listClassifications(service.id);
        if (classes.ok) {
          const match = await this.deps.catalog.matchByKeywords(classes.value, classificationKeywords);
          if (match) {
            fields.classificationId = match.id;
            fields.classificationName = match.displayName;
          }
        }
      }
      if (!this.sessions.isCurrent(state, op)) return fail('cancelled', '已取消。');
      const draft = this.drafts.create(state.id, fields);
      state.draftId = draft.id;
      return { ok: true, value: draft };
    } finally {
      this.sessions.end(state, op);
    }
  }

  private baseFields(state: SessionState, settings: Settings, userText: string[]): TicketDraftFields {
    const resource = state.selectedResource;
    const contact = settings.rememberContact && settings.contact ? { ...settings.contact } : { ...DEFAULT_CONTACT };
    if (!contact.email && isValidEmail(this.accountUser)) contact.email = this.accountUser;
    const first = userText[0].replace(/\s+/g, ' ').trim();
    const description = this.appendResourceContext(`问题描述：\n${userText.join('\n\n')}`, resource);
    return {
      title: first.slice(0, 100),
      description: description.slice(0, 5000),
      subscriptionId: resource?.subscriptionId ?? this.selectedSubscriptionId ?? '',
      serviceId: '',
      serviceName: '',
      classificationId: '',
      classificationName: '',
      severity: 'moderate',
      advancedDiagnosticConsent: 'Yes',
      contact,
      technicalResourceId: resource?.id ?? '',
    };
  }

  private appendResourceContext(text: string, resource: ResourceSummary | undefined): string {
    const block = resource
      ? `\n\n受影响资源：\n- 名称：${resource.name}\n- 类型：${resource.type}\n- 订阅：${resource.subscriptionName} (${resource.subscriptionId})\n- 资源组：${resource.resourceGroup}\n- 区域：${resource.location}\n- 资源 ID：${resource.id}`
      : '\n\n受影响资源：未指定（未找到或未选择资源 ID，本工单为服务级工单）。';
    return `${text}${block}`;
  }

  private buildDraftPrompt(state: SessionState, settings: Settings): string {
    const context = this.buildChatPrompt(state, settings);
    return [
      context,
      '',
      '## 任务',
      '根据以上对话整理一张 Azure 技术支持工单。只输出一个 JSON 对象，不要输出其他文字：',
      '{"title": "简洁标题（不超过 100 字）", "description": "详细描述：现象、开始时间、影响、已做排查、相关错误信息", "serviceKeywords": ["英文服务名关键词"], "classificationKeywords": ["英文问题分类关键词"]}',
      '不要编造未提供的事实；未知信息写“未提供”。不要包含密码、密钥或令牌。',
    ].join('\n');
  }

  getDraft(id: unknown): Result<TicketDraft> {
    return typeof id === 'string' ? this.drafts.get(id) : fail('invalid-input', '草稿 ID 无效。');
  }

  updateDraft(id: unknown, revision: unknown, fields: TicketDraftFields): Result<TicketDraft> {
    if (typeof id !== 'string' || typeof revision !== 'number') return fail('invalid-input', '参数无效。');
    return this.drafts.update(id, revision, fields);
  }

  previewDraft(id: unknown): Result<DraftPreview> {
    return typeof id === 'string' ? this.drafts.preview(id) : fail('invalid-input', '草稿 ID 无效。');
  }

  async submitDraft(id: unknown, revision: unknown): Promise<Result<TicketDraft>> {
    if (typeof id !== 'string' || typeof revision !== 'number') return fail('invalid-input', '参数无效。');
    const result = await this.drafts.submit(id, revision, this.deps.confirmSubmit);
    if (result.ok) {
      this.rememberContactIfEnabled(result.value);
      const state = this.sessions.get(result.value.sessionId);
      if (state) {
        const d = result.value;
        const text =
          d.status === 'created' && d.result
            ? `工单已创建：${d.result.name}\n${d.result.portalUrl}`
            : d.status === 'uncertain'
              ? `提交结果未知：${d.lastError?.message ?? ''}\n请使用“查询工单状态”确认，不要重复提交。`
              : `提交失败：${d.lastError ? formatError(d.lastError) : ''}\n草稿已保留，可修改后重试。`;
        this.sessions.addMessage(state, { role: d.status === 'created' ? 'assistant' : 'error', text });
      }
    }
    return result;
  }

  private rememberContactIfEnabled(draft: TicketDraft): void {
    const settings = this.deps.settings.get();
    if (draft.status === 'created' && settings.rememberContact) {
      this.deps.settings.update({ ...settings, contact: draft.fields.contact });
    }
  }

  checkTicketStatus(id: unknown): Promise<Result<TicketDraft>> {
    if (typeof id !== 'string') return Promise.resolve(fail('invalid-input', '草稿 ID 无效。'));
    return this.drafts.checkStatus(id);
  }
}

export function formatError(error: AppError): string {
  return redact([error.message, error.hint].filter(Boolean).join('\n'));
}
