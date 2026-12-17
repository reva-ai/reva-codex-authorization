import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildActionContext,
  buildInvokeAgentContext,
  buildToolResponseTransmission,
  buildTransmission,
  osAttribute,
  serializeToolResponse,
  truncatePrompt,
} from '../src/context';
import { AGENT_TYPE } from '../src/ingestionClient';
import { CedarActionMapping } from '../src/types';

const session = { sessionId: 'sess-1', entrypoint: 'cli', lastSeen: 1234 };

function mapping(actionName: CedarActionMapping['actionName'], extra: Partial<CedarActionMapping> = {}): CedarActionMapping {
  return { actionName, resourceType: 'File', resourceId: 'repo/a.ts', ...extra };
}

test('agentType is the Codex constant on every action', () => {
  assert.equal(AGENT_TYPE, 'Codex');
  for (const action of ['executeBash', 'write', 'edit', 'invokeTool', 'spawn'] as const) {
    assert.equal(buildActionContext(mapping(action)).agentType, 'Codex');
  }
  assert.equal(buildInvokeAgentContext().agentType, 'Codex');
});

test('prompt is NEVER placed in context — the RTG manages that field and rejects it', () => {
  for (const action of ['executeBash', 'read', 'write', 'edit', 'glob', 'grep', 'invokeTool', 'spawn'] as const) {
    assert.ok(!('prompt' in buildActionContext(mapping(action))), `${action} must not carry prompt`);
  }
  assert.ok(!('prompt' in buildInvokeAgentContext()));
});

test('executeBash carries the real command string', () => {
  const ctx = buildActionContext(mapping('executeBash', { command: 'Get-Content server.js' }));
  assert.equal(ctx.command, 'Get-Content server.js');
});

test('executeBash with no command still sends the declared attribute, empty', () => {
  // The schema declares `command` as required on executeBash, so omitting it
  // would be a schema violation even when the string is empty.
  assert.equal(buildActionContext(mapping('executeBash')).command, '');
});

test('command is sent ONLY on executeBash — closed context per action', () => {
  for (const action of ['read', 'write', 'edit', 'glob', 'grep', 'invokeTool', 'spawn'] as const) {
    const ctx = buildActionContext(mapping(action, { command: 'leaked' }));
    assert.ok(!('command' in ctx), `${action} must not carry command`);
  }
});

test('subagentIndex is sent only on spawn, and defaults to 1', () => {
  assert.equal(buildActionContext(mapping('spawn'), { subagentIndex: 4 }).subagentIndex, 4);
  assert.equal(buildActionContext(mapping('spawn')).subagentIndex, 1);
  for (const action of ['executeBash', 'write', 'edit', 'invokeTool'] as const) {
    assert.ok(!('subagentIndex' in buildActionContext(mapping(action))));
  }
});

test('context never carries hops or conversation — RTG records those itself', () => {
  // If the caller supplies them RTG keeps them and does not attach what it
  // recorded, so even a stray extra must not reach the wire.
  const actions = ['executeBash', 'read', 'write', 'edit', 'glob', 'grep', 'invokeTool', 'spawn'] as const;
  for (const action of actions) {
    const ctx = buildActionContext(mapping(action), { hops: [{ seq: 1 }], conversationMessages: [{ seq: 1 }] } as any);
    assert.ok(!('hops' in ctx), `${action} must not carry hops`);
    assert.ok(!('conversation' in ctx), `${action} must not carry conversation`);
  }
  const invokeAgent = buildInvokeAgentContext();
  assert.ok(!('hops' in invokeAgent));
  assert.ok(!('conversation' in invokeAgent));
});

test('session scalars ride on every action, defaulting to empty rather than undefined', () => {
  const ctx = buildActionContext(mapping('write'), { activeSessionCount: 2, currentSession: session });
  assert.equal(ctx.activeSessionCount, 2);
  assert.equal(ctx.sessionId, 'sess-1');
  assert.equal(ctx.sessionEntryPoint, 'cli');
  assert.equal(ctx.sessionLastSeen, 1234);

  const bare = buildActionContext(mapping('write'));
  assert.equal(bare.activeSessionCount, 0);
  assert.equal(bare.sessionId, '');
  assert.equal(bare.sessionEntryPoint, '');
  assert.equal(bare.sessionLastSeen, 0);
});

test('timestamp is epoch milliseconds', () => {
  const before = Date.now();
  const ts = buildActionContext(mapping('write')).timestamp;
  assert.ok(Number.isInteger(ts) && ts >= before);
});

test('transmission uses the canonical direct-AI shape', () => {
  assert.deepEqual(buildTransmission('do the thing', 'user'), {
    promptKey: 'userQuery',
    userQuery: 'do the thing',
    role: 'user',
    contentType: 'text/plain',
  });
});

test('a blank transmission falls back, and an entirely blank one throws', () => {
  assert.equal(buildTransmission('   ', 'assistant', 'Bash').userQuery, 'Bash');
  assert.throws(() => buildTransmission('', 'assistant', '   '), /nonblank current prompt/);
});

test('buildToolResponseTransmission keeps the PreToolUse query in userQuery and puts a structured tool_response in response', () => {
  const transmission = buildToolResponseTransmission({ ok: true }, 'apply_patch');
  assert.equal(transmission.role, 'tool');
  assert.equal(transmission.promptKey, 'userQuery');
  assert.equal(transmission.contentType, 'text/plain');
  assert.equal(transmission.userQuery, 'apply_patch');
  assert.equal(transmission.response, '{"ok":true}');
});

test('buildToolResponseTransmission keeps a string tool_response in response and the original query in userQuery', () => {
  const transmission = buildToolResponseTransmission('done', 'apply_patch');
  assert.equal(transmission.contentType, 'text/plain');
  assert.equal(transmission.userQuery, 'apply_patch');
  assert.equal(transmission.response, 'done');
});

test('serializeToolResponse treats null/undefined as empty string', () => {
  assert.equal(serializeToolResponse(undefined), '');
  assert.equal(serializeToolResponse(null), '');
  const transmission = buildToolResponseTransmission(null, 'apply_patch');
  assert.equal(transmission.userQuery, 'apply_patch');
  assert.equal(transmission.response, '');
});

test('an oversized tool response is truncated to 10000 characters plus an ellipsis', () => {
  assert.equal(serializeToolResponse('y'.repeat(10000)), 'y'.repeat(10000));
  assert.equal(serializeToolResponse('y'.repeat(10001)), `${'y'.repeat(10000)}…`);
});


test('model rides on every action beside agentType', () => {
  for (const action of ['executeBash', 'read', 'write', 'edit', 'glob', 'grep', 'invokeTool', 'spawn'] as const) {
    const ctx = buildActionContext(mapping(action), { model: 'gpt-5.6-terra' });
    assert.equal(ctx.model, 'gpt-5.6-terra');
    assert.equal(ctx.agentType, 'Codex');
  }
});

test('invokeAgent carries model too, so every action in a turn agrees', () => {
  const ctx = buildInvokeAgentContext(1, session, { model: 'gpt-5.6-terra' });
  assert.equal(ctx.model, 'gpt-5.6-terra');
});

test('a missing model is sent as empty rather than guessed', () => {
  assert.equal(buildActionContext(mapping('executeBash')).model, '');
  assert.equal(buildInvokeAgentContext().model, '');
});

test('osAttribute reports the real OS: Windows, macOS or Linux', () => {
  // Policy-visible strings: a Cedar policy matching "macOS" depends on these.
  assert.equal(osAttribute('win32'), 'Windows');
  assert.equal(osAttribute('darwin'), 'macOS');
  assert.equal(osAttribute('linux'), 'Linux');
  // Codex ships only for those three; any other Unix-like platform is Linux.
  for (const unixLike of ['freebsd', 'openbsd', 'aix', 'sunos'] as const) {
    assert.equal(osAttribute(unixLike), 'Linux', `${unixLike} reports as Linux`);
  }
});

test('os and machineId are present on every action', () => {
  const expectedOs = osAttribute();
  const ctx = buildActionContext(mapping('write'), { machineId: 'machine-abc' });
  assert.equal(ctx.os, expectedOs);
  assert.equal(ctx.machineId, 'machine-abc');

  const invoke = buildInvokeAgentContext(1, session, { machineId: 'machine-abc' });
  assert.equal(invoke.os, expectedOs);
  assert.equal(invoke.machineId, 'machine-abc');
});

test('machineId is left out, never sent empty, when no real id was read', () => {
  assert.ok(!('machineId' in buildActionContext(mapping('write'))));
  assert.ok(!('machineId' in buildInvokeAgentContext()));
  assert.ok(!('machineId' in buildActionContext(mapping('write'), { machineId: '' })));
});

test('a prompt of up to 10000 characters is kept whole', () => {
  const prompt = 'x'.repeat(10000);
  assert.equal(truncatePrompt(prompt), prompt);
});

test('a longer prompt is truncated to 10000 characters with an ellipsis', () => {
  assert.equal(truncatePrompt('x'.repeat(10001)), `${'x'.repeat(10000)}…`);
});
