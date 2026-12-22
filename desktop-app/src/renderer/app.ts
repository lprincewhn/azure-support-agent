import type {
  AppError,
  ChatMessage,
  CheckItem,
  ClassificationOption,
  DesktopApi,
  EnvCheck,
  Language,
  Result,
  ServiceOption,
  SessionDetail,
  SessionSummary,
  Settings,
  TicketDraft,
  TicketDraftFields,
} from '../shared/types';

declare global {
  interface Window {
    desktopApi: DesktopApi;
  }
}

const api = window.desktopApi;

const STRINGS = {
  'zh-hans': {
    environment: '环境',
    recheck: '重新检查',
    subscription: '当前订阅（仅本应用）',
    sessions: '会话',
    newSession: '新建',
    settings: '设置',
    language: '界面与回答语言',
    modelProvider: '模型',
    modelNone: '不使用模型（规则生成草稿）',
    rememberContact: '提交成功后记住联系人信息',
    retentionNote: '会话仅保存在内存中，关闭应用后清除。',
    cancel: '取消',
    resourcePlaceholder: '资源名称，例如 my-vm-01',
    allSubscriptions: '搜索全部订阅',
    searchResource: '搜索资源',
    activityLog: '查询活动日志',
    generateDraft: '生成工单草稿',
    messagePlaceholder: '描述你遇到的 Azure 问题…（Ctrl+Enter 发送）',
    send: '发送',
    draft: '工单草稿',
    draftEmpty: '在对话中描述问题后，点击“生成工单草稿”。草稿只有在你确认后才会提交。',
    title: '标题',
    description: '描述',
    subscriptionId: '订阅 ID',
    service: '服务',
    classification: '问题分类',
    severity: '严重级别',
    consent: '允许高级诊断信息收集',
    resourceId: '受影响资源 ID（可选）',
    contact: '联系人',
    email: '邮箱',
    firstName: '名',
    lastName: '姓',
    country: '国家/地区（ISO 3 位）',
    contactLanguage: '支持语言',
    timezone: '时区',
    save: '保存修改',
    preview: '预览命令',
    submit: '提交工单…',
    checkStatus: '查询工单状态',
    envAz: 'Azure CLI',
    envSupport: 'support 扩展',
    envLogin: 'Azure 登录',
    envModel: '模型',
    checking: '检查中…',
    noSubscriptions: '（无可用订阅）',
    newSessionTitle: '新会话',
    noResource: '未选择资源',
    resource: '资源',
    included: '发送给模型',
    remove: '删除',
    selectMatch: '选择',
    modelNotice:
      '首次发送提示：你的消息以及勾选“发送给模型”的工具结果会通过 Claude Code 发送到模型服务。请勿粘贴密码、密钥或令牌。是否继续？',
    statusEditing: '编辑中',
    statusSubmitting: '提交中',
    statusCreated: '已创建',
    statusFailed: '失败',
    statusUncertain: '结果未知',
    unsaved: '有未保存的修改，请先保存。',
    noService: '（请选择服务）',
    noClassification: '（请选择问题分类）',
    openPortal: '在 Azure 门户中打开',
    uncertainNote: '提交结果未知。请点击“查询工单状态”确认，不要重复提交。',
  },
  en: {
    environment: 'Environment',
    recheck: 'Re-check',
    subscription: 'Subscription (this app only)',
    sessions: 'Sessions',
    newSession: 'New',
    settings: 'Settings',
    language: 'Language',
    modelProvider: 'Model',
    modelNone: 'No model (rule-based drafts)',
    rememberContact: 'Remember contact after a successful submission',
    retentionNote: 'Sessions are kept in memory only and cleared when the app closes.',
    cancel: 'Cancel',
    resourcePlaceholder: 'Resource name, e.g. my-vm-01',
    allSubscriptions: 'All subscriptions',
    searchResource: 'Search resource',
    activityLog: 'Activity log',
    generateDraft: 'Generate ticket draft',
    messagePlaceholder: 'Describe your Azure issue… (Ctrl+Enter to send)',
    send: 'Send',
    draft: 'Ticket draft',
    draftEmpty: 'Describe the issue, then click "Generate ticket draft". Nothing is submitted without your confirmation.',
    title: 'Title',
    description: 'Description',
    subscriptionId: 'Subscription ID',
    service: 'Service',
    classification: 'Problem classification',
    severity: 'Severity',
    consent: 'Allow advanced diagnostic information',
    resourceId: 'Affected resource ID (optional)',
    contact: 'Contact',
    email: 'Email',
    firstName: 'First name',
    lastName: 'Last name',
    country: 'Country (ISO 3)',
    contactLanguage: 'Preferred language',
    timezone: 'Time zone',
    save: 'Save',
    preview: 'Preview command',
    submit: 'Submit ticket…',
    checkStatus: 'Check ticket status',
    envAz: 'Azure CLI',
    envSupport: 'support extension',
    envLogin: 'Azure sign-in',
    envModel: 'Model',
    checking: 'Checking…',
    noSubscriptions: '(no subscriptions)',
    newSessionTitle: 'New session',
    noResource: 'No resource selected',
    resource: 'Resource',
    included: 'Send to model',
    remove: 'Remove',
    selectMatch: 'Select',
    modelNotice:
      'First message notice: your messages and tool results marked "Send to model" are sent to the model service through Claude Code. Do not paste passwords, keys or tokens. Continue?',
    statusEditing: 'Editing',
    statusSubmitting: 'Submitting',
    statusCreated: 'Created',
    statusFailed: 'Failed',
    statusUncertain: 'Uncertain',
    unsaved: 'You have unsaved changes. Save first.',
    noService: '(select a service)',
    noClassification: '(select a classification)',
    openPortal: 'Open in Azure portal',
    uncertainNote: 'The submission result is unknown. Use "Check ticket status" instead of submitting again.',
  },
} as const;

type StringKey = keyof (typeof STRINGS)['zh-hans'];

const state: {
  settings?: Settings;
  env?: EnvCheck;
  sessions: SessionSummary[];
  current?: SessionDetail;
  draft?: TicketDraft;
  draftDirty: boolean;
  services: ServiceOption[];
  classifications: ClassificationOption[];
  modelNoticeAccepted: boolean;
} = { sessions: [], draftDirty: false, services: [], classifications: [], modelNoticeAccepted: false };

function t(key: StringKey): string {
  const lang: Language = state.settings?.language ?? 'zh-hans';
  return STRINGS[lang][key];
}

function $<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function errorText(error: AppError): string {
  return [error.message, error.hint].filter(Boolean).join('\n');
}

function showBanner(text?: string): void {
  const banner = $('banner');
  banner.textContent = text ?? '';
  banner.hidden = !text;
}

/** Unwraps a Result, showing the error in the banner when it failed. */
function unwrap<T>(result: Result<T>): T | undefined {
  if (result.ok) return result.value;
  showBanner(errorText(result.error));
  return undefined;
}

function applyI18n(): void {
  document.documentElement.lang = state.settings?.language === 'en' ? 'en' : 'zh-Hans';
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((node) => {
    node.textContent = t(node.dataset.i18n as StringKey);
  });
  document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-i18n-placeholder]').forEach((node) => {
    node.placeholder = t(node.dataset.i18nPlaceholder as StringKey);
  });
}

// ---- Environment --------------------------------------------------------------------------------

function renderEnv(): void {
  const list = $('env-list');
  list.replaceChildren();
  const env = state.env;
  const items: [StringKey, CheckItem | undefined][] = [
    ['envAz', env?.azCli],
    ['envSupport', env?.supportExtension],
    ['envLogin', env?.login],
    ['envModel', env?.model],
  ];
  for (const [key, item] of items) {
    const li = el('li', item ? (item.ok ? 'ok' : 'bad') : 'pending');
    li.append(el('span', 'label', t(key)));
    const detail = item ? (item.error ? errorText(item.error) : item.detail) : t('checking');
    if (detail) li.append(el('span', 'detail', detail));
    list.append(li);
  }
  const select = $<HTMLSelectElement>('subscription-select');
  select.replaceChildren();
  const subs = env?.subscriptions ?? [];
  if (subs.length === 0) select.append(new Option(t('noSubscriptions'), ''));
  for (const sub of subs) {
    select.append(new Option(`${sub.name} (${sub.id.slice(0, 8)}…)`, sub.id, false, sub.id === env?.selectedSubscriptionId));
  }
  select.disabled = subs.length === 0;
}

async function checkEnvironment(): Promise<void> {
  state.env = undefined;
  renderEnv();
  $<HTMLButtonElement>('env-refresh').disabled = true;
  try {
    state.env = unwrap(await api.checkEnvironment());
  } finally {
    $<HTMLButtonElement>('env-refresh').disabled = false;
    renderEnv();
  }
}

// ---- Sessions ----------------------------------------------------------------------------------

function renderSessions(): void {
  const list = $('session-list');
  list.replaceChildren();
  for (const s of state.sessions) {
    const li = el('li', [s.id === state.current?.id ? 'active' : '', s.busy ? 'busy' : ''].join(' ').trim(), s.title || t('newSessionTitle'));
    li.title = s.title;
    li.addEventListener('click', () => void openSession(s.id));
    list.append(li);
  }
}

async function refreshSessions(): Promise<void> {
  state.sessions = unwrap(await api.listSessions()) ?? state.sessions;
  renderSessions();
}

function renderMessage(message: ChatMessage): HTMLElement {
  const box = el('div', `msg ${message.role}`, message.text);
  if (message.matches && message.matches.length > 1) {
    const matches = el('div', 'matches');
    for (const match of message.matches) {
      const isSelected = state.current?.selectedResource?.id === match.id;
      const button = el(
        'button',
        undefined,
        `${isSelected ? '✔ ' : ''}${match.name} · ${match.type} · ${match.resourceGroup} · ${match.subscriptionName}`,
      );
      button.type = 'button';
      button.title = match.id;
      button.addEventListener('click', () => void withSession((id) => api.selectResource(id, match.id)));
      matches.append(button);
    }
    box.append(matches);
  }
  if (message.role === 'tool') {
    const meta = el('div', 'meta');
    if (message.source?.operation) meta.append(el('span', undefined, message.source.operation));
    const label = el('label', 'check');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = message.includeInModel !== false;
    checkbox.addEventListener('change', () =>
      void withSession((id) => api.setMessageIncluded(id, message.id, checkbox.checked)),
    );
    label.append(checkbox, el('span', undefined, t('included')));
    const remove = el('button', undefined, t('remove'));
    remove.type = 'button';
    remove.addEventListener('click', () => void withSession((id) => api.removeMessage(id, message.id)));
    meta.append(label, remove);
    box.append(meta);
  }
  return box;
}

function renderSession(): void {
  const s = state.current;
  $('session-title').textContent = s?.title || t('newSessionTitle');
  const r = s?.selectedResource;
  $('session-resource').textContent = r ? `${t('resource')}: ${r.name} · ${r.type} · ${r.subscriptionName}` : t('noResource');
  $('session-step').textContent = s?.busy ? s.step ?? '…' : '';
  $('cancel').hidden = !s?.busy;
  for (const id of ['send', 'resource-search', 'activity-log', 'draft-generate']) {
    $<HTMLButtonElement>(id).disabled = !s || s.busy;
  }
  $<HTMLButtonElement>('activity-log').disabled = !s || s.busy || !r;
  const messages = $('messages');
  const atBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;
  messages.replaceChildren(...(s?.messages ?? []).map(renderMessage));
  if (atBottom) messages.scrollTop = messages.scrollHeight;
  renderSessions();
}

async function openSession(id: string): Promise<void> {
  const detail = unwrap(await api.getSession(id));
  if (!detail) return;
  state.current = detail;
  renderSession();
  await loadDraft(detail.draftId);
}

async function newSession(): Promise<void> {
  const detail = unwrap(await api.createSession());
  if (!detail) return;
  state.current = detail;
  await refreshSessions();
  renderSession();
  await loadDraft(undefined);
}

/** Runs a session operation and applies the returned session detail if it is still the current session. */
async function withSession(fn: (id: string) => Promise<Result<SessionDetail>>): Promise<void> {
  const current = state.current;
  if (!current) return;
  showBanner();
  const detail = unwrap(await fn(current.id));
  if (detail && state.current?.id === detail.id) {
    state.current = detail;
    renderSession();
  }
}

async function sendMessage(): Promise<void> {
  const input = $<HTMLTextAreaElement>('message-input');
  const text = input.value.trim();
  if (!text || !state.current || state.current.busy) return;
  if (state.settings?.modelProvider === 'claude-code' && !state.modelNoticeAccepted) {
    if (!window.confirm(t('modelNotice'))) return;
    state.modelNoticeAccepted = true;
  }
  input.value = '';
  await withSession((id) => api.sendMessage(id, text));
}

// ---- Draft -------------------------------------------------------------------------------------

const STATUS_KEYS: Record<TicketDraft['status'], StringKey> = {
  editing: 'statusEditing',
  submitting: 'statusSubmitting',
  created: 'statusCreated',
  failed: 'statusFailed',
  uncertain: 'statusUncertain',
};

function fillSelect(select: HTMLSelectElement, options: { id: string; displayName: string }[], value: string, placeholder: string): void {
  select.replaceChildren(new Option(placeholder, ''));
  let found = false;
  for (const option of options) {
    const selected = option.id.toLowerCase() === value.toLowerCase();
    found ||= selected;
    select.append(new Option(option.displayName, option.id, false, selected));
  }
  if (value && !found) select.append(new Option(value, value, false, true));
}

async function loadClassifications(serviceId: string, selected: string): Promise<void> {
  state.classifications = [];
  if (serviceId) {
    const result = await api.listClassifications(serviceId);
    state.classifications = result.ok ? result.value : [];
    if (!result.ok) showBanner(errorText(result.error));
  }
  fillSelect($<HTMLSelectElement>('d-classification'), state.classifications, selected, t('noClassification'));
}

async function ensureServices(): Promise<void> {
  if (state.services.length) return;
  const result = await api.listServices();
  if (result.ok) state.services = result.value;
  else showBanner(errorText(result.error));
}

async function loadDraft(draftId: string | undefined): Promise<void> {
  if (!draftId) {
    state.draft = undefined;
    state.draftDirty = false;
    renderDraft();
    return;
  }
  const draft = unwrap(await api.getDraft(draftId));
  if (!draft) return;
  await setDraft(draft);
}

async function setDraft(draft: TicketDraft): Promise<void> {
  const serviceChanged = state.draft?.fields.serviceId !== draft.fields.serviceId || state.draft?.id !== draft.id;
  state.draft = draft;
  state.draftDirty = false;
  await ensureServices();
  fillSelect($<HTMLSelectElement>('d-service'), state.services, draft.fields.serviceId, t('noService'));
  if (serviceChanged || !state.classifications.length) {
    await loadClassifications(draft.fields.serviceId, draft.fields.classificationId);
  } else {
    fillSelect($<HTMLSelectElement>('d-classification'), state.classifications, draft.fields.classificationId, t('noClassification'));
  }
  renderDraft();
}

function setValue(id: string, value: string): void {
  ($(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value = value;
}

function getValue(id: string): string {
  return ($(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value.trim();
}

function renderDraft(): void {
  const draft = state.draft;
  $('draft-empty').hidden = Boolean(draft);
  $('draft-form').hidden = !draft;
  const badge = $('draft-status');
  badge.className = `badge ${draft?.status ?? ''}`;
  badge.textContent = draft ? `${t(STATUS_KEYS[draft.status])} · r${draft.revision}` : '';
  if (!draft) return;
  const f = draft.fields;
  setValue('d-title', f.title);
  setValue('d-description', f.description);
  setValue('d-subscription', f.subscriptionId);
  setValue('d-severity', f.severity);
  setValue('d-consent', f.advancedDiagnosticConsent);
  setValue('d-resource', f.technicalResourceId);
  setValue('c-email', f.contact.email);
  setValue('c-first', f.contact.firstName);
  setValue('c-last', f.contact.lastName);
  setValue('c-country', f.contact.country);
  setValue('c-language', f.contact.language);
  setValue('c-timezone', f.contact.timezone);
  const editable = draft.status === 'editing' || draft.status === 'failed';
  $('draft-form')
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')
    .forEach((node) => (node.disabled = !editable));
  $('draft-problems').replaceChildren(...draft.problems.map((p) => el('li', undefined, p)));
  $<HTMLButtonElement>('draft-save').disabled = !editable;
  $<HTMLButtonElement>('draft-preview').disabled = false;
  $<HTMLButtonElement>('draft-submit').disabled = !editable || draft.problems.length > 0;
  $<HTMLButtonElement>('draft-check').hidden = !(draft.status === 'uncertain' || draft.status === 'created' || draft.status === 'failed');
  const result = $('draft-result');
  result.replaceChildren();
  if (draft.result) {
    result.append(el('div', undefined, `${draft.result.name}${draft.result.status ? ` · ${draft.result.status}` : ''}`));
    const link = el('a', undefined, t('openPortal'));
    link.href = draft.result.portalUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    result.append(link);
  } else if (draft.status === 'uncertain') {
    result.append(el('div', undefined, t('uncertainNote')));
  }
  if (draft.lastError && draft.status !== 'created') result.append(el('div', 'problems', errorText(draft.lastError)));
}

function readDraftFields(): TicketDraftFields | undefined {
  const draft = state.draft;
  if (!draft) return undefined;
  const serviceId = getValue('d-service');
  const classificationId = getValue('d-classification');
  return {
    title: getValue('d-title'),
    description: getValue('d-description'),
    subscriptionId: getValue('d-subscription'),
    serviceId,
    serviceName: state.services.find((s) => s.id === serviceId)?.displayName ?? (serviceId === draft.fields.serviceId ? draft.fields.serviceName : ''),
    classificationId,
    classificationName:
      state.classifications.find((c) => c.id === classificationId)?.displayName ??
      (classificationId === draft.fields.classificationId ? draft.fields.classificationName : ''),
    severity: getValue('d-severity') as TicketDraftFields['severity'],
    advancedDiagnosticConsent: getValue('d-consent') === 'No' ? 'No' : 'Yes',
    technicalResourceId: getValue('d-resource'),
    contact: {
      email: getValue('c-email'),
      firstName: getValue('c-first'),
      lastName: getValue('c-last'),
      country: getValue('c-country'),
      language: getValue('c-language'),
      timezone: getValue('c-timezone'),
      method: 'email',
    },
  };
}

async function saveDraft(): Promise<boolean> {
  const draft = state.draft;
  const fields = readDraftFields();
  if (!draft || !fields) return false;
  showBanner();
  const updated = unwrap(await api.updateDraft(draft.id, draft.revision, fields));
  if (!updated) return false;
  await setDraft(updated);
  return true;
}

async function generateDraft(): Promise<void> {
  const current = state.current;
  if (!current) return;
  showBanner();
  const pending = api.generateDraft(current.id);
  const draft = unwrap(await pending);
  await openSession(current.id);
  if (draft) await setDraft(draft);
}

async function previewDraft(): Promise<void> {
  const draft = state.draft;
  if (!draft) return;
  if (state.draftDirty && !(await saveDraft())) return;
  const preview = unwrap(await api.previewDraft(draft.id));
  const output = $('draft-preview-output');
  output.hidden = !preview;
  output.textContent = preview ? preview.command : '';
}

async function submitDraft(): Promise<void> {
  const draft = state.draft;
  if (!draft) return;
  if (state.draftDirty) {
    showBanner(t('unsaved'));
    return;
  }
  showBanner();
  $<HTMLButtonElement>('draft-submit').disabled = true;
  try {
    const result = await api.submitDraft(draft.id, draft.revision);
    const updated = unwrap(result);
    if (updated) await setDraft(updated);
    else await loadDraft(draft.id);
  } finally {
    renderDraft();
    if (state.current) await openSession(state.current.id);
  }
}

async function checkStatus(): Promise<void> {
  const draft = state.draft;
  if (!draft) return;
  showBanner();
  $<HTMLButtonElement>('draft-check').disabled = true;
  try {
    const updated = unwrap(await api.checkTicketStatus(draft.id));
    if (updated) await setDraft(updated);
  } finally {
    $<HTMLButtonElement>('draft-check').disabled = false;
  }
}

// ---- Settings ----------------------------------------------------------------------------------

function renderSettings(): void {
  const s = state.settings;
  if (!s) return;
  setValue('setting-language', s.language);
  setValue('setting-model', s.modelProvider);
  $<HTMLInputElement>('setting-remember').checked = s.rememberContact;
}

async function saveSettings(): Promise<void> {
  const current = state.settings;
  if (!current) return;
  const next: Settings = {
    ...current,
    language: getValue('setting-language') === 'en' ? 'en' : 'zh-hans',
    modelProvider: getValue('setting-model') === 'none' ? 'none' : 'claude-code',
    rememberContact: $<HTMLInputElement>('setting-remember').checked,
  };
  const saved = unwrap(await api.updateSettings(next));
  if (!saved) {
    renderSettings();
    return;
  }
  const modelChanged = saved.modelProvider !== current.modelProvider;
  state.settings = saved;
  applyI18n();
  renderSettings();
  renderEnv();
  renderSession();
  renderDraft();
  if (modelChanged) await checkEnvironment();
}

// ---- Wiring ------------------------------------------------------------------------------------

function bind(): void {
  $('env-refresh').addEventListener('click', () => void checkEnvironment());
  $('subscription-select').addEventListener('change', async () => {
    const id = getValue('subscription-select');
    const selected = unwrap(await api.selectSubscription(id));
    if (selected && state.env) state.env.selectedSubscriptionId = selected;
  });
  $('session-new').addEventListener('click', () => void newSession());
  $('cancel').addEventListener('click', () => void withSession((id) => api.cancel(id)));
  $('composer').addEventListener('submit', (event) => {
    event.preventDefault();
    void sendMessage();
  });
  $('message-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      void sendMessage();
    }
  });
  const search = () => {
    const name = getValue('resource-name');
    if (!name) return;
    const all = $<HTMLInputElement>('resource-all').checked;
    void withSession((id) => api.searchResources(id, name, all));
  };
  $('resource-search').addEventListener('click', search);
  $('resource-name').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') search();
  });
  $('activity-log').addEventListener('click', () => void withSession((id) => api.queryActivityLog(id)));
  $('draft-generate').addEventListener('click', () => void generateDraft());

  const form = $<HTMLFormElement>('draft-form');
  form.addEventListener('input', () => {
    state.draftDirty = true;
    $('draft-preview-output').hidden = true;
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveDraft();
  });
  $('d-service').addEventListener('change', () => {
    state.draftDirty = true;
    void loadClassifications(getValue('d-service'), '');
  });
  $('draft-preview').addEventListener('click', () => void previewDraft());
  $('draft-submit').addEventListener('click', () => void submitDraft());
  $('draft-check').addEventListener('click', () => void checkStatus());

  for (const id of ['setting-language', 'setting-model', 'setting-remember']) {
    $(id).addEventListener('change', () => void saveSettings());
  }

  api.onSessionUpdated(({ session }) => {
    const index = state.sessions.findIndex((s) => s.id === session.id);
    if (index >= 0) state.sessions[index] = session;
    else state.sessions.push(session);
    if (state.current?.id === session.id) {
      void api.getSession(session.id).then((result) => {
        if (result.ok && state.current?.id === result.value.id) {
          state.current = result.value;
          renderSession();
        }
      });
    } else {
      renderSessions();
    }
  });
}

async function init(): Promise<void> {
  state.settings = unwrap(await api.getSettings());
  applyI18n();
  renderSettings();
  bind();
  renderEnv();
  renderDraft();
  await newSession();
  await checkEnvironment();
}

void init();
