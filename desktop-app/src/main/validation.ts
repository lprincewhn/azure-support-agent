import type { ContactProfile, Settings, TicketDraftFields } from '../shared/types';

export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@<>()[\],;:"]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const PLACEHOLDER_WORDS = /(^|[^a-z])(example\.(com|org|net)|test@test|user@domain|your[-_ ]?(name|email)|first ?name|last ?name|placeholder|todo|tbd|xxx+|n\/a|none|unknown)($|[^a-z])/i;
const PLACEHOLDER_SYNTAX = /<[^>]*>|\$\{|\{\{/;
const RESOURCE_ID = /^\/subscriptions\/[0-9a-f-]{36}\/resourceGroups\/[^/]+\/providers\/[^/]+\/.+$/i;
const SEVERITIES = new Set(['minimal', 'moderate', 'critical', 'highestcriticalimpact']);

export const DEFAULT_CONTACT: ContactProfile = {
  email: '',
  firstName: '',
  lastName: '',
  country: 'CHN',
  language: 'zh-hans',
  timezone: 'China Standard Time',
  method: 'email',
};

export function isPlaceholder(value: string): boolean {
  return PLACEHOLDER_WORDS.test(value.trim()) || PLACEHOLDER_SYNTAX.test(value);
}

export function isValidEmail(value: string): boolean {
  return EMAIL.test(value.trim()) && !isPlaceholder(value);
}

export function validateContact(contact: ContactProfile): string[] {
  const problems: string[] = [];
  if (!isValidEmail(contact.email)) problems.push('联系人邮箱必须是真实有效的邮箱地址。');
  for (const [label, value] of [['名', contact.firstName], ['姓', contact.lastName]] as const) {
    if (!value.trim()) problems.push(`联系人${label}不能为空。`);
    else if (isPlaceholder(value)) problems.push(`联系人${label}看起来是占位符，请填写真实姓名。`);
    else if (value.length > 64) problems.push(`联系人${label}过长。`);
  }
  if (!/^[A-Z]{3}$/.test(contact.country)) problems.push('联系人国家需为 ISO 3166-1 alpha-3 代码，例如 CHN。');
  if (!contact.language.trim()) problems.push('联系人语言不能为空。');
  if (!contact.timezone.trim()) problems.push('联系人时区不能为空。');
  if (contact.method !== 'email') problems.push('联系方式仅支持 email。');
  return problems;
}

/** Validates the editable draft fields. Classification ownership is checked against the selected service. */
export function validateDraftFields(fields: TicketDraftFields, options: { allowHighestCritical?: boolean } = {}): string[] {
  const problems: string[] = [];
  if (!fields.title.trim()) problems.push('标题不能为空。');
  else if (fields.title.length > 200) problems.push('标题不能超过 200 个字符。');
  if (!fields.description.trim()) problems.push('问题描述不能为空。');
  else if (fields.description.length > 5000) problems.push('问题描述不能超过 5000 个字符。');
  if (!GUID.test(fields.subscriptionId)) problems.push('请选择有效的订阅。');
  if (!/^\/providers\/Microsoft\.Support\/services\/[0-9a-f-]{36}$/i.test(fields.serviceId)) problems.push('请选择支持服务。');
  if (!fields.classificationId) problems.push('请选择问题分类。');
  else if (!fields.classificationId.toLowerCase().startsWith(`${fields.serviceId.toLowerCase()}/problemclassifications/`)) {
    problems.push('问题分类不属于所选服务。');
  }
  if (!SEVERITIES.has(fields.severity)) problems.push('严重级别无效。');
  else if (fields.severity === 'highestcriticalimpact' && !options.allowHighestCritical) {
    problems.push('最高严重级别仅在用户明确要求时使用，请先确认。');
  }
  if (fields.advancedDiagnosticConsent !== 'Yes' && fields.advancedDiagnosticConsent !== 'No') problems.push('高级诊断授权无效。');
  if (fields.technicalResourceId) {
    if (!RESOURCE_ID.test(fields.technicalResourceId)) problems.push('技术资源 ID 格式无效。');
    else if (!fields.technicalResourceId.toLowerCase().startsWith(`/subscriptions/${fields.subscriptionId.toLowerCase()}/`)) {
      problems.push('技术资源不在所选订阅中。');
    }
  }
  problems.push(...validateContact(fields.contact));
  return problems;
}

/** Strict shape check for untrusted IPC input. Returns undefined if the value is not a draft-fields object. */
export function coerceDraftFields(value: unknown): TicketDraftFields | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const str = (key: string, obj: Record<string, unknown> = v) => (typeof obj[key] === 'string' ? (obj[key] as string) : undefined);
  const contactRaw = v.contact;
  if (typeof contactRaw !== 'object' || contactRaw === null) return undefined;
  const c = contactRaw as Record<string, unknown>;
  const fields = {
    title: str('title'),
    description: str('description'),
    subscriptionId: str('subscriptionId'),
    serviceId: str('serviceId'),
    serviceName: str('serviceName'),
    classificationId: str('classificationId'),
    classificationName: str('classificationName'),
    severity: str('severity'),
    advancedDiagnosticConsent: str('advancedDiagnosticConsent'),
    technicalResourceId: str('technicalResourceId'),
    contact: {
      email: str('email', c),
      firstName: str('firstName', c),
      lastName: str('lastName', c),
      country: str('country', c),
      language: str('language', c),
      timezone: str('timezone', c),
      method: str('method', c),
    },
  };
  const flat = [...Object.values(fields).filter((x) => typeof x !== 'object'), ...Object.values(fields.contact)];
  if (flat.some((x) => x === undefined)) return undefined;
  if (flat.some((x) => typeof x === 'string' && x.length > 6000)) return undefined;
  return {
    ...(fields as unknown as TicketDraftFields),
    title: fields.title!.trim(),
    contact: {
      ...(fields.contact as unknown as ContactProfile),
      email: fields.contact.email!.trim(),
      firstName: fields.contact.firstName!.trim(),
      lastName: fields.contact.lastName!.trim(),
    },
  };
}

export function coerceSettings(value: unknown, current: Settings): Settings | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const v = value as Record<string, unknown>;
  const language = v.language === 'en' ? 'en' : v.language === 'zh-hans' ? 'zh-hans' : undefined;
  const modelProvider = v.modelProvider === 'none' ? 'none' : v.modelProvider === 'claude-code' ? 'claude-code' : undefined;
  if (!language || !modelProvider || typeof v.rememberContact !== 'boolean') return undefined;
  const optionalPath = (key: string) => {
    const raw = v[key];
    if (raw === undefined || raw === null || raw === '') return undefined;
    return typeof raw === 'string' && raw.length < 1024 ? raw.trim() : null;
  };
  const claudeExecutable = optionalPath('claudeExecutable');
  const azExecutable = optionalPath('azExecutable');
  if (claudeExecutable === null || azExecutable === null) return undefined;
  let contact: ContactProfile | undefined;
  if (v.rememberContact && v.contact !== undefined) {
    const fake = coerceDraftFields({
      title: '', description: '', subscriptionId: '', serviceId: '', serviceName: '', classificationId: '',
      classificationName: '', severity: '', advancedDiagnosticConsent: '', technicalResourceId: '', contact: v.contact,
    });
    if (!fake) return undefined;
    contact = fake.contact;
  }
  return { ...current, language, modelProvider, retention: 'memory', rememberContact: v.rememberContact, contact, claudeExecutable, azExecutable };
}
