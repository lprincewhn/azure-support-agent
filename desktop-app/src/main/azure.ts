import type {
  AppError,
  ClassificationOption,
  ResourceSummary,
  Result,
  ServiceOption,
  Subscription,
  TicketDraftFields,
  TicketResult,
} from '../shared/types';
import { buildChildEnv, classifyRunFailure, type ProcessRunner, redact } from './exec';
import type { Executable } from './executables';

const AZ_ENV_PREFIXES = ['AZURE_CONFIG_DIR', 'AZURE_CORE_', 'AZURE_EXTENSION_DIR'];
const DEFAULT_TIMEOUT = 60_000;
const MAX_OUTPUT = 8 * 1024 * 1024;

export interface AzCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

export function portalUrlForTicket(ticketId: string): string {
  return `https://portal.azure.com/#resource${ticketId}`;
}

export function parseSubscriptions(raw: unknown): Subscription[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => ({
      id: String(item.id ?? ''),
      name: String(item.name ?? ''),
      tenantId: String(item.tenantId ?? ''),
      state: String(item.state ?? ''),
      isDefault: item.isDefault === true,
    }))
    .filter((sub) => sub.id.length > 0);
}

export function parseResources(raw: unknown, subscription: { id: string; name: string }): ResourceSummary[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .filter((item) => typeof item.id === 'string' && item.id.startsWith('/subscriptions/'))
    .map((item) => ({
      id: String(item.id),
      name: String(item.name ?? ''),
      type: String(item.type ?? ''),
      resourceGroup: String(item.resourceGroup ?? ''),
      location: String(item.location ?? ''),
      subscriptionId: subscription.id,
      subscriptionName: subscription.name,
    }));
}

export function summarizeActivityLog(raw: unknown, maxEvents = 20): string {
  if (!Array.isArray(raw) || raw.length === 0) return '最近 24 小时没有活动日志记录。';
  const lines = raw.slice(0, maxEvents).map((item) => {
    const event = (item ?? {}) as Record<string, any>;
    const time = String(event.eventTimestamp ?? '');
    const operation = String(event.operationName?.localizedValue ?? event.operationName?.value ?? '');
    const status = String(event.status?.localizedValue ?? event.status?.value ?? '');
    const level = String(event.level ?? '');
    return `${time} | ${level} | ${operation} | ${status}`;
  });
  const more = raw.length > maxEvents ? `\n…另有 ${raw.length - maxEvents} 条未显示。` : '';
  return redact(`最近 24 小时活动日志（最多 ${maxEvents} 条）：\n${lines.join('\n')}${more}`);
}

export function buildCreateTicketArgs(fields: TicketDraftFields, ticketName: string): string[] {
  const args = [
    'support', 'in-subscription', 'tickets', 'create',
    '--subscription', fields.subscriptionId,
    '--ticket-name', ticketName,
    '--title', fields.title,
    '--description', fields.description,
    '--problem-classification', fields.classificationId,
    '--severity', fields.severity,
    '--advanced-diagnostic-consent', fields.advancedDiagnosticConsent,
    '--contact-country', fields.contact.country,
    '--contact-email', fields.contact.email,
    '--contact-first-name', fields.contact.firstName,
    '--contact-last-name', fields.contact.lastName,
    '--contact-language', fields.contact.language,
    '--contact-method', fields.contact.method,
    '--contact-timezone', fields.contact.timezone,
  ];
  if (fields.technicalResourceId) args.push('--technical-resource', fields.technicalResourceId);
  return args;
}

/** Human-readable version of the create command for the confirmation preview. */
export function describeCommand(args: string[]): string {
  return ['az', ...args.map((arg) => (/^[A-Za-z0-9_./:-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "''")}'`))].join(' ');
}

export function parseTicket(raw: unknown): TicketResult | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== 'string' || !item.id.includes('/providers/Microsoft.Support/')) return undefined;
  const properties = (item.properties ?? {}) as Record<string, unknown>;
  const status = typeof item.status === 'string' ? item.status : typeof properties.status === 'string' ? properties.status : undefined;
  return { id: item.id, name: String(item.name ?? ''), status, portalUrl: portalUrlForTicket(item.id) };
}

export class AzureCli {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly executable: () => Executable,
  ) {}

  async run(args: string[], options: AzCallOptions = {}): Promise<Result<unknown>> {
    const exe = this.executable();
    const output = await this.runner(exe.file, [...exe.prefixArgs, ...args, '--only-show-errors', '-o', 'json'], {
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT,
      maxOutputBytes: MAX_OUTPUT,
      signal: options.signal,
      env: buildChildEnv(process.env, AZ_ENV_PREFIXES, exe.env),
    });
    if (output.code !== 0 || output.timedOut || output.cancelled || output.spawnError || output.truncated) {
      return { ok: false, error: classifyRunFailure(output, 'az') };
    }
    const text = output.stdout.trim();
    if (!text) return { ok: true, value: null };
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch {
      return { ok: false, error: { kind: 'unknown', message: 'Azure CLI 返回了无法解析的输出。' } };
    }
  }

  async version(): Promise<Result<{ cli: string; extensions: Record<string, string> }>> {
    const result = await this.run(['version'], { timeoutMs: 30_000 });
    if (!result.ok) return result;
    const value = (result.value ?? {}) as Record<string, any>;
    return { ok: true, value: { cli: String(value['azure-cli'] ?? ''), extensions: value.extensions ?? {} } };
  }

  async accountShow(): Promise<Result<{ subscriptionId: string; user: string }>> {
    const result = await this.run(['account', 'show']);
    if (!result.ok) return result;
    const value = (result.value ?? {}) as Record<string, any>;
    return { ok: true, value: { subscriptionId: String(value.id ?? ''), user: String(value.user?.name ?? '') } };
  }

  async listSubscriptions(): Promise<Result<Subscription[]>> {
    const result = await this.run(['account', 'list']);
    if (!result.ok) return result;
    return { ok: true, value: parseSubscriptions(result.value) };
  }

  async findResources(name: string, subscription: { id: string; name: string }, signal?: AbortSignal): Promise<Result<ResourceSummary[]>> {
    const result = await this.run(['resource', 'list', '--name', name, '--subscription', subscription.id], { signal });
    if (!result.ok) return result;
    return { ok: true, value: parseResources(result.value, subscription) };
  }

  async activityLog(resourceId: string, subscriptionId: string, signal?: AbortSignal): Promise<Result<string>> {
    const result = await this.run(
      ['monitor', 'activity-log', 'list', '--resource-id', resourceId, '--subscription', subscriptionId, '--offset', '1d', '--max-events', '50'],
      { signal, timeoutMs: 90_000 },
    );
    if (!result.ok) return result;
    return { ok: true, value: summarizeActivityLog(result.value) };
  }

  async listServices(): Promise<Result<ServiceOption[]>> {
    const result = await this.run(['support', 'services', 'list']);
    if (!result.ok) return result;
    if (!Array.isArray(result.value)) return { ok: true, value: [] };
    return {
      ok: true,
      value: result.value.map((item: any) => ({
        id: String(item.id),
        displayName: String(item.displayName ?? item.name),
        resourceTypes: Array.isArray(item.resourceTypes) ? item.resourceTypes.map(String) : [],
      })),
    };
  }

  async listClassifications(serviceGuid: string): Promise<Result<ClassificationOption[]>> {
    const result = await this.run(['support', 'services', 'problem-classifications', 'list', '--service-name', serviceGuid]);
    if (!result.ok) return result;
    if (!Array.isArray(result.value)) return { ok: true, value: [] };
    return {
      ok: true,
      value: result.value.map((item: any) => ({ id: String(item.id), displayName: String(item.displayName ?? item.name) })),
    };
  }

  async createTicket(fields: TicketDraftFields, ticketName: string): Promise<Result<TicketResult>> {
    const result = await this.run(buildCreateTicketArgs(fields, ticketName), { timeoutMs: 180_000 });
    if (!result.ok) return result;
    const ticket = parseTicket(result.value);
    if (!ticket) {
      const error: AppError = { kind: 'uncertain', message: 'Azure CLI 已返回，但输出中没有工单 ID，无法确认是否创建成功。', hint: '请使用“查询工单状态”确认。' };
      return { ok: false, error };
    }
    return { ok: true, value: ticket };
  }

  async showTicket(ticketName: string, subscriptionId: string): Promise<Result<TicketResult | undefined>> {
    const exe = this.executable();
    const output = await this.runner(
      exe.file,
      [...exe.prefixArgs, 'support', 'in-subscription', 'tickets', 'show', '--ticket-name', ticketName, '--subscription', subscriptionId, '--only-show-errors', '-o', 'json'],
      { timeoutMs: DEFAULT_TIMEOUT, maxOutputBytes: MAX_OUTPUT, env: buildChildEnv(process.env, AZ_ENV_PREFIXES, exe.env) },
    );
    if (output.code !== 0 && /resourcenotfound|not found|notfound/i.test(output.stderr)) {
      return { ok: true, value: undefined };
    }
    if (output.code !== 0 || output.timedOut || output.spawnError) return { ok: false, error: classifyRunFailure(output, 'az') };
    try {
      return { ok: true, value: parseTicket(JSON.parse(output.stdout)) };
    } catch {
      return { ok: false, error: { kind: 'unknown', message: 'Azure CLI 返回了无法解析的输出。' } };
    }
  }
}
