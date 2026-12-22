// Types shared by the main process, preload bridge and renderer.
// This file must contain only type declarations so the renderer can import it with `import type`.

export type ErrorKind =
  | 'missing-cli'
  | 'missing-extension'
  | 'not-logged-in'
  | 'auth-expired'
  | 'permission'
  | 'not-found'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'invalid-input'
  | 'model'
  | 'conflict'
  | 'uncertain'
  | 'unknown';

export interface AppError {
  kind: ErrorKind;
  message: string;
  hint?: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: AppError };

export type Language = 'zh-hans' | 'en';
export type ModelProvider = 'claude-code' | 'none';

export interface Subscription {
  id: string;
  name: string;
  tenantId: string;
  state: string;
  isDefault: boolean;
}

export interface CheckItem {
  ok: boolean;
  detail?: string;
  error?: AppError;
}

export interface EnvCheck {
  azCli: CheckItem;
  supportExtension: CheckItem;
  login: CheckItem;
  model: CheckItem & { provider: ModelProvider };
  subscriptions: Subscription[];
  selectedSubscriptionId?: string;
}

export interface ResourceSummary {
  id: string;
  name: string;
  type: string;
  resourceGroup: string;
  location: string;
  subscriptionId: string;
  subscriptionName: string;
}

export interface SubscriptionSearchStatus {
  id: string;
  name: string;
  matchCount: number;
  error?: AppError;
}

export interface ResourceSearchResult {
  query: string;
  matches: ResourceSummary[];
  searched: SubscriptionSearchStatus[];
}

export type MessageRole = 'user' | 'assistant' | 'tool' | 'error';

export interface ChatMessage {
  id: string;
  role: MessageRole;
  text: string;
  createdAt: number;
  /** Where the content came from, e.g. the read-only Azure CLI query and subscription. */
  source?: { subscriptionId?: string; subscriptionName?: string; operation?: string };
  /** Tool results can be excluded from what is sent to the model. */
  includeInModel?: boolean;
  /** Resource matches attached to a search result, for disambiguation in the UI. */
  matches?: ResourceSummary[];
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: number;
  busy: boolean;
  step?: string;
}

export interface SessionDetail extends SessionSummary {
  messages: ChatMessage[];
  selectedResource?: ResourceSummary;
  draftId?: string;
}

export interface ContactProfile {
  email: string;
  firstName: string;
  lastName: string;
  country: string;
  language: string;
  timezone: string;
  method: 'email';
}

export type Severity = 'minimal' | 'moderate' | 'critical' | 'highestcriticalimpact';

export interface TicketDraftFields {
  title: string;
  description: string;
  subscriptionId: string;
  serviceId: string;
  serviceName: string;
  classificationId: string;
  classificationName: string;
  severity: Severity;
  advancedDiagnosticConsent: 'Yes' | 'No';
  contact: ContactProfile;
  technicalResourceId: string;
}

export type DraftStatus = 'editing' | 'submitting' | 'created' | 'failed' | 'uncertain';

export interface TicketResult {
  id: string;
  name: string;
  status?: string;
  portalUrl: string;
}

export interface TicketDraft {
  id: string;
  sessionId: string;
  revision: number;
  ticketName: string;
  fields: TicketDraftFields;
  status: DraftStatus;
  problems: string[];
  lastError?: AppError;
  result?: TicketResult;
}

export interface DraftPreview {
  draftId: string;
  revision: number;
  ticketName: string;
  subscriptionName: string;
  fields: TicketDraftFields;
  /** Redacted, human-readable command that will be executed after confirmation. */
  command: string;
  problems: string[];
}

export interface ServiceOption {
  id: string;
  displayName: string;
  resourceTypes: string[];
}

export interface ClassificationOption {
  id: string;
  displayName: string;
}

export interface Settings {
  language: Language;
  modelProvider: ModelProvider;
  /** Sessions are kept in memory only; persistence is intentionally not implemented in the MVP. */
  retention: 'memory';
  rememberContact: boolean;
  contact?: ContactProfile;
  claudeExecutable?: string;
  azExecutable?: string;
}

export interface SessionUpdate {
  session: SessionSummary;
}

export interface DesktopApi {
  checkEnvironment(): Promise<Result<EnvCheck>>;
  selectSubscription(subscriptionId: string): Promise<Result<string>>;

  createSession(): Promise<Result<SessionDetail>>;
  listSessions(): Promise<Result<SessionSummary[]>>;
  getSession(sessionId: string): Promise<Result<SessionDetail>>;
  sendMessage(sessionId: string, text: string): Promise<Result<SessionDetail>>;
  cancel(sessionId: string): Promise<Result<SessionDetail>>;
  setMessageIncluded(sessionId: string, messageId: string, included: boolean): Promise<Result<SessionDetail>>;
  removeMessage(sessionId: string, messageId: string): Promise<Result<SessionDetail>>;

  searchResources(sessionId: string, name: string, allSubscriptions: boolean): Promise<Result<SessionDetail>>;
  selectResource(sessionId: string, resourceId: string): Promise<Result<SessionDetail>>;
  queryActivityLog(sessionId: string): Promise<Result<SessionDetail>>;

  listServices(): Promise<Result<ServiceOption[]>>;
  listClassifications(serviceId: string): Promise<Result<ClassificationOption[]>>;

  generateDraft(sessionId: string): Promise<Result<TicketDraft>>;
  getDraft(draftId: string): Promise<Result<TicketDraft>>;
  updateDraft(draftId: string, revision: number, fields: TicketDraftFields): Promise<Result<TicketDraft>>;
  previewDraft(draftId: string): Promise<Result<DraftPreview>>;
  submitDraft(draftId: string, revision: number): Promise<Result<TicketDraft>>;
  checkTicketStatus(draftId: string): Promise<Result<TicketDraft>>;

  getSettings(): Promise<Result<Settings>>;
  updateSettings(settings: Settings): Promise<Result<Settings>>;

  onSessionUpdated(listener: (update: SessionUpdate) => void): () => void;
}
