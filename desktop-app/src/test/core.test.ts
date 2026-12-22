import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DraftPreview, Result, TicketDraftFields, TicketResult } from '../shared/types';
import { buildCreateTicketArgs, parseResources, parseTicket, summarizeActivityLog } from '../main/azure';
import { DraftManager, isUncertainFailure, type TicketBackend } from '../main/drafts';
import { classifyRunFailure, redact, type RunOutput } from '../main/exec';
import { extractJsonObject, parseClaudeOutput } from '../main/model';
import { SessionStore } from '../main/sessions';
import { isPlaceholder, isValidEmail, validateDraftFields } from '../main/validation';

const SUB = '11111111-2222-3333-4444-555555555555';
const SERVICE = '/providers/Microsoft.Support/services/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const OTHER_SERVICE = '/providers/Microsoft.Support/services/ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee';

function validFields(overrides: Partial<TicketDraftFields> = {}): TicketDraftFields {
  return {
    title: 'VM cannot start',
    description: 'The VM fails to start since this morning.',
    subscriptionId: SUB,
    serviceId: SERVICE,
    serviceName: 'Virtual Machine running Windows',
    classificationId: `${SERVICE}/problemClassifications/12345678-1234-1234-1234-123456789012`,
    classificationName: 'Cannot start',
    severity: 'moderate',
    advancedDiagnosticConsent: 'Yes',
    technicalResourceId: '',
    contact: {
      email: 'alice@contoso.com',
      firstName: 'Alice',
      lastName: 'Wang',
      country: 'CHN',
      language: 'zh-hans',
      timezone: 'China Standard Time',
      method: 'email',
    },
    ...overrides,
  };
}

function run(overrides: Partial<RunOutput>): RunOutput {
  return { code: 1, stdout: '', stderr: '', timedOut: false, cancelled: false, truncated: false, ...overrides };
}

const ticket: TicketResult = {
  id: `/subscriptions/${SUB}/providers/Microsoft.Support/supportTickets/t1`,
  name: 't1',
  status: 'Open',
  portalUrl: 'https://portal.azure.com/#resource/x',
};

class FakeBackend implements TicketBackend {
  creates = 0;
  next: Result<TicketResult> = { ok: true, value: ticket };
  shown: Result<TicketResult | undefined> = { ok: true, value: undefined };
  gate?: Promise<void>;
  async createTicket(): Promise<Result<TicketResult>> {
    this.creates += 1;
    if (this.gate) await this.gate;
    return this.next;
  }
  async showTicket(): Promise<Result<TicketResult | undefined>> {
    return this.shown;
  }
}

const yes = async (_: DraftPreview) => true;

test('validation accepts a complete draft', () => {
  assert.deepEqual(validateDraftFields(validFields()), []);
});

test('validation rejects placeholders and invalid emails', () => {
  assert.ok(isPlaceholder('<your name>'));
  assert.ok(isPlaceholder('TBD'));
  assert.ok(!isValidEmail('user@example.com'));
  assert.ok(!isValidEmail('not-an-email'));
  assert.ok(isValidEmail('alice@contoso.com'));
  const problems = validateDraftFields(validFields({ contact: { ...validFields().contact, firstName: 'First Name' } }));
  assert.ok(problems.some((p) => p.includes('占位符')));
});

test('validation enforces classification ownership and highest severity', () => {
  const wrong = validateDraftFields(
    validFields({ classificationId: `${OTHER_SERVICE}/problemClassifications/12345678-1234-1234-1234-123456789012` }),
  );
  assert.ok(wrong.includes('问题分类不属于所选服务。'));
  assert.equal(validateDraftFields(validFields({ severity: 'highestcriticalimpact' })).length, 1);
  assert.deepEqual(validateDraftFields(validFields({ severity: 'highestcriticalimpact' }), { allowHighestCritical: true }), []);
  const foreign = validateDraftFields(
    validFields({ technicalResourceId: '/subscriptions/99999999-2222-3333-4444-555555555555/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm' }),
  );
  assert.ok(foreign.includes('技术资源不在所选订阅中。'));
});

test('draft update rejects stale revisions', () => {
  const manager = new DraftManager(new FakeBackend(), () => 'sub');
  const draft = manager.create('s', validFields());
  const updated = manager.update(draft.id, draft.revision, validFields({ title: 'New title' }));
  assert.ok(updated.ok);
  const stale = manager.update(draft.id, draft.revision, validFields());
  assert.ok(!stale.ok && stale.error.kind === 'conflict');
});

test('cancelled confirmation does not create a ticket', async () => {
  const backend = new FakeBackend();
  const manager = new DraftManager(backend, () => 'sub');
  const draft = manager.create('s', validFields());
  const result = await manager.submit(draft.id, draft.revision, async () => false);
  assert.ok(!result.ok && result.error.kind === 'cancelled');
  assert.equal(backend.creates, 0);
  assert.equal(manager.get(draft.id).ok && manager.get(draft.id).ok, true);
});

test('invalid drafts are not submitted', async () => {
  const backend = new FakeBackend();
  const manager = new DraftManager(backend, () => 'sub');
  const draft = manager.create('s', validFields({ title: '' }));
  const result = await manager.submit(draft.id, draft.revision, yes);
  assert.ok(!result.ok && result.error.kind === 'invalid-input');
  assert.equal(backend.creates, 0);
});

test('concurrent submissions are blocked and created drafts cannot be resubmitted', async () => {
  const backend = new FakeBackend();
  let release!: () => void;
  backend.gate = new Promise((resolve) => (release = resolve));
  const manager = new DraftManager(backend, () => 'sub');
  const draft = manager.create('s', validFields());
  const first = manager.submit(draft.id, draft.revision, yes);
  await new Promise((resolve) => setImmediate(resolve));
  const second = await manager.submit(draft.id, draft.revision, yes);
  assert.ok(!second.ok && second.error.kind === 'conflict');
  release();
  const done = await first;
  assert.ok(done.ok && done.value.status === 'created' && done.value.result?.name === 't1');
  const again = await manager.submit(draft.id, done.value.revision, yes);
  assert.ok(!again.ok);
  assert.equal(backend.creates, 1);
});

test('timeouts become uncertain, block retries and are resolved by checking status', async () => {
  const backend = new FakeBackend();
  backend.next = { ok: false, error: { kind: 'timeout', message: 'timeout' } };
  const manager = new DraftManager(backend, () => 'sub');
  const draft = manager.create('s', validFields());
  const result = await manager.submit(draft.id, draft.revision, yes);
  assert.ok(result.ok && result.value.status === 'uncertain');
  const retry = await manager.submit(draft.id, draft.revision, yes);
  assert.ok(!retry.ok && retry.error.kind === 'uncertain');
  assert.ok(!manager.update(draft.id, draft.revision, validFields()).ok);
  assert.equal(backend.creates, 1);

  backend.shown = { ok: true, value: ticket };
  const checked = await manager.checkStatus(draft.id);
  assert.ok(checked.ok && checked.value.status === 'created');
});

test('uncertain drafts that are not found in Azure become failed and editable', async () => {
  const backend = new FakeBackend();
  backend.next = { ok: false, error: { kind: 'network', message: 'reset' } };
  const manager = new DraftManager(backend, () => 'sub');
  const draft = manager.create('s', validFields());
  await manager.submit(draft.id, draft.revision, yes);
  const checked = await manager.checkStatus(draft.id);
  assert.ok(checked.ok && checked.value.status === 'failed');
  assert.ok(manager.update(draft.id, checked.value.revision, validFields()).ok);
});

test('isUncertainFailure distinguishes explicit rejections', () => {
  assert.equal(isUncertainFailure({ kind: 'timeout', message: '' }), true);
  assert.equal(isUncertainFailure({ kind: 'unknown', message: 'connection dropped' }), true);
  assert.equal(isUncertainFailure({ kind: 'unknown', message: '(BadRequest) The severity is invalid' }), false);
  assert.equal(isUncertainFailure({ kind: 'permission', message: '' }), false);
});

test('azure parsers', () => {
  const resources = parseResources(
    [
      { id: `/subscriptions/${SUB}/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm1`, name: 'vm1', type: 'Microsoft.Compute/virtualMachines', resourceGroup: 'rg', location: 'eastus' },
      { id: 'bogus', name: 'x' },
      null,
    ],
    { id: SUB, name: 'Dev' },
  );
  assert.equal(resources.length, 1);
  assert.equal(resources[0].subscriptionName, 'Dev');

  assert.equal(parseTicket({ id: '/subscriptions/x/resourceGroups/rg' }), undefined);
  const parsed = parseTicket({ id: ticket.id, name: 't1', properties: { status: 'Open' } });
  assert.equal(parsed?.status, 'Open');
  assert.ok(parsed?.portalUrl.startsWith('https://portal.azure.com/'));

  assert.match(summarizeActivityLog([]), /没有活动日志/);
  const log = summarizeActivityLog([{ eventTimestamp: 't', level: 'Error', operationName: { value: 'op' }, status: { value: 'Failed' }, caller: 'bob@contoso.com' }]);
  assert.match(log, /t \| Error \| op \| Failed/);
  assert.doesNotMatch(log, /contoso/);
});

test('create ticket args are an argv array with optional technical resource', () => {
  const args = buildCreateTicketArgs(validFields({ title: "it's broken; rm -rf" }), 'name1');
  assert.deepEqual(args.slice(0, 4), ['support', 'in-subscription', 'tickets', 'create']);
  assert.equal(args[args.indexOf('--title') + 1], "it's broken; rm -rf");
  assert.ok(!args.includes('--technical-resource'));
  const withResource = buildCreateTicketArgs(validFields({ technicalResourceId: '/subscriptions/x/resourceGroups/rg/providers/a/b' }), 'n');
  assert.ok(withResource.includes('--technical-resource'));
});

test('classifyRunFailure and redact', () => {
  assert.equal(classifyRunFailure(run({ cancelled: true }), 'az').kind, 'cancelled');
  assert.equal(classifyRunFailure(run({ timedOut: true }), 'az').kind, 'timeout');
  const enoent = Object.assign(new Error('spawn az ENOENT'), { code: 'ENOENT' });
  assert.equal(classifyRunFailure(run({ spawnError: enoent }), 'az').kind, 'missing-cli');
  assert.equal(classifyRunFailure(run({ stderr: "ERROR: Please run 'az login' to setup account." }), 'az').kind, 'not-logged-in');
  assert.equal(classifyRunFailure(run({ stderr: 'AuthorizationFailed: no access' }), 'az').kind, 'permission');
  assert.equal(classifyRunFailure(run({ stderr: "ERROR: 'support' is misspelled or not recognized" }), 'az').kind, 'missing-extension');

  const text = redact('Bearer abcdefghijkl password=hunter2 sk-abcdefghijklmnop mail me@x.com eyJhbGciOiJ.eyJzdWIiOiJ.c2lnbmF0dXJl');
  for (const secret of ['abcdefghijkl', 'hunter2', 'sk-abcdefghijklmnop', 'me@x.com', 'eyJhbGciOiJ']) {
    assert.ok(!text.includes(secret), `${secret} leaked in ${text}`);
  }
});

test('model output parsing', () => {
  assert.deepEqual(parseClaudeOutput(JSON.stringify({ result: 'hi', is_error: false }), '', 0), { ok: true, value: 'hi' });
  const denied = parseClaudeOutput(JSON.stringify({ result: 'API Error: 403', is_error: true }), '', 1);
  assert.ok(!denied.ok && denied.error.kind === 'model');
  assert.ok(!parseClaudeOutput('not json', 'boom', 1).ok);
  assert.deepEqual(extractJsonObject('here:\n```json\n{"title":"x"}\n```'), { title: 'x' });
  assert.equal(extractJsonObject('no json'), undefined);
  assert.equal(extractJsonObject('[1,2]'), undefined);
});

test('session cancel invalidates the running operation', () => {
  const store = new SessionStore();
  const session = store.create();
  const op = store.begin(session, 'working');
  assert.ok(op);
  assert.equal(store.begin(session, 'again'), undefined);
  assert.ok(store.cancel(session));
  assert.ok(op.signal.aborted);
  assert.equal(store.isCurrent(session, op), false);
  store.end(session, op);
  assert.equal(session.busy, false);
  const next = store.begin(session, 'next');
  assert.ok(next && store.isCurrent(session, next));
});
