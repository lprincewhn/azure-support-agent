import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopApi, SessionUpdate } from '../shared/types';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

const api: DesktopApi = {
  checkEnvironment: () => invoke('env:check'),
  selectSubscription: (id) => invoke('env:selectSubscription', id),

  createSession: () => invoke('session:create'),
  listSessions: () => invoke('session:list'),
  getSession: (id) => invoke('session:get', id),
  sendMessage: (id, text) => invoke('session:send', id, text),
  cancel: (id) => invoke('session:cancel', id),
  setMessageIncluded: (id, messageId, included) => invoke('session:setIncluded', id, messageId, included),
  removeMessage: (id, messageId) => invoke('session:removeMessage', id, messageId),

  searchResources: (id, name, all) => invoke('azure:searchResources', id, name, all),
  selectResource: (id, resourceId) => invoke('azure:selectResource', id, resourceId),
  queryActivityLog: (id) => invoke('azure:activityLog', id),

  listServices: () => invoke('catalog:services'),
  listClassifications: (serviceId) => invoke('catalog:classifications', serviceId),

  generateDraft: (id) => invoke('draft:generate', id),
  getDraft: (id) => invoke('draft:get', id),
  updateDraft: (id, revision, fields) => invoke('draft:update', id, revision, fields),
  previewDraft: (id) => invoke('draft:preview', id),
  submitDraft: (id, revision) => invoke('draft:submit', id, revision),
  checkTicketStatus: (id) => invoke('draft:checkStatus', id),

  getSettings: () => invoke('settings:get'),
  updateSettings: (settings) => invoke('settings:update', settings),

  onSessionUpdated: (listener) => {
    const handler = (_event: unknown, update: SessionUpdate) => listener(update);
    ipcRenderer.on('session-updated', handler);
    return () => {
      ipcRenderer.removeListener('session-updated', handler);
    };
  },
};

contextBridge.exposeInMainWorld('desktopApi', api);
