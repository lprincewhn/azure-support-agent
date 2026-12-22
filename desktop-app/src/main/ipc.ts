import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { Result } from '../shared/types';
import { redact } from './exec';
import type { SupportService } from './service';
import type { SettingsStore } from './settings';
import { coerceDraftFields, coerceSettings } from './validation';

const MAX_ID = 200;

function id(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID ? value : undefined;
}

function invalid<T>(): Result<T> {
  return { ok: false, error: { kind: 'invalid-input', message: '请求参数无效。' } };
}

/** Registers every renderer-callable operation. All arguments are untrusted and validated here or in the service. */
export function registerIpc(
  ipcMain: IpcMain,
  service: SupportService,
  settings: SettingsStore,
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean,
): void {
  const handle = (channel: string, fn: (...args: unknown[]) => Result<unknown> | Promise<Result<unknown>>) => {
    ipcMain.handle(channel, async (event, ...args: unknown[]) => {
      if (!isTrustedSender(event)) return { ok: false, error: { kind: 'permission', message: '拒绝来自未知页面的请求。' } };
      try {
        return await fn(...args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, error: { kind: 'unknown', message: redact(`内部错误：${message}`) } };
      }
    });
  };

  handle('env:check', () => service.checkEnvironment());
  handle('env:selectSubscription', (subId) => service.selectSubscription(subId));

  handle('session:create', () => service.createSession());
  handle('session:list', () => service.listSessions());
  handle('session:get', (sid) => (id(sid) ? service.getSession(sid) : invalid()));
  handle('session:send', (sid, text) => (id(sid) ? service.sendMessage(sid, text) : invalid()));
  handle('session:cancel', (sid) => (id(sid) ? service.cancel(sid) : invalid()));
  handle('session:setIncluded', (sid, mid, included) =>
    id(sid) && id(mid) ? service.setMessageIncluded(sid, mid, included) : invalid(),
  );
  handle('session:removeMessage', (sid, mid) => (id(sid) && id(mid) ? service.removeMessage(sid, mid) : invalid()));

  handle('azure:searchResources', (sid, name, all) =>
    id(sid) && typeof all === 'boolean' ? service.searchResources(sid, name, all) : invalid(),
  );
  handle('azure:selectResource', (sid, resourceId) =>
    id(sid) && typeof resourceId === 'string' && resourceId.length <= 1000 ? service.selectResource(sid, resourceId) : invalid(),
  );
  handle('azure:activityLog', (sid) => (id(sid) ? service.queryActivityLog(sid) : invalid()));

  handle('catalog:services', () => service.listServices());
  handle('catalog:classifications', (serviceId) =>
    typeof serviceId === 'string' && serviceId.length <= 300 ? service.listClassifications(serviceId) : invalid(),
  );

  handle('draft:generate', (sid) => (id(sid) ? service.generateDraft(sid) : invalid()));
  handle('draft:get', (did) => (id(did) ? service.getDraft(did) : invalid()));
  handle('draft:update', (did, revision, fields) => {
    const coerced = coerceDraftFields(fields);
    if (!id(did) || !Number.isInteger(revision) || !coerced) return invalid();
    return service.updateDraft(did, revision, coerced);
  });
  handle('draft:preview', (did) => (id(did) ? service.previewDraft(did) : invalid()));
  handle('draft:submit', (did, revision) =>
    id(did) && Number.isInteger(revision) ? service.submitDraft(did, revision) : invalid(),
  );
  handle('draft:checkStatus', (did) => (id(did) ? service.checkTicketStatus(did) : invalid()));

  handle('settings:get', () => ({ ok: true, value: settings.get() }));
  handle('settings:update', (value) => {
    const next = coerceSettings(value, settings.get());
    return next ? { ok: true, value: settings.update(next) } : invalid();
  });
}
