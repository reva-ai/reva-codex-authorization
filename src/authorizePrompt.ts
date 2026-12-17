import { getActiveSessionCount, markSessionActive } from './activeSessions';
import { loadConfig } from './config';
import { debugLog } from './debug';
import { resolveMachineId } from './deviceId';
import { truncatePrompt } from './context';
import { additionalContextAndExit, allowAndExit, conditionalAllowNotice, denyAndExit, passThroughAndExit } from './hookOutput';
import { resolveSessionEntrypoint, resolveUserEmail } from './identity';
import { buildInvokeAgentRequest } from './invokeAgent';
import { triggerMcpDiscoveryIfDue } from './mcpIngestionTrigger';
import { readPluginVersionGate } from './pluginVersionGate';
import { evaluate } from './rtgClient';
import { resolveDataDir } from './pluginPaths';
import { resetSpawnCounter } from './spawnCounter';
import { readStdin } from './stdin';
import { buildSessionContext, buildTraceId, deriveSpanId, traceparentHeader } from './trace';
import { UserPromptSubmitInput } from './types';

// UserPromptSubmit gates the whole turn: one invokeAgent evaluation of
// User -> Agent, before Codex does anything with the prompt.
//
// Single-resource by nature — the resource is the Agent itself — so this is
// the one entrypoint that does not go through evaluateAll().
async function main(): Promise<void> {
  const raw = await readStdin();
  const input: UserPromptSubmitInput = JSON.parse(raw);
  const cfg = loadConfig();
  const dataDir = resolveDataDir();

  // SessionStart latches an outdated plugin. Block the turn here before
  // evaluate so the model never runs on a version-blocked session.
  // (SessionStart itself cannot block under Codex's schema.)
  const versionGate = readPluginVersionGate(input.session_id, dataDir);
  if (versionGate.status === 'blocked') {
    debugLog(`UserPromptSubmit: plugin version blocked — ${versionGate.reason}`);
    denyAndExit(versionGate.reason);
  }

  // Closes the gap between SessionStart's once-per-session discovery pass
  // and an MCP server added mid-session: UserPromptSubmit fires every turn,
  // so re-checking here (throttled to ~15 minutes, see
  // mcpIngestionTrigger.ts) picks up a new server well before the next
  // SessionStart would. A no-op, non-blocking cache read when not yet due.
  triggerMcpDiscoveryIfDue(input.cwd, dataDir);

  const userEmail = resolveUserEmail();
  const prompt = input.prompt ? truncatePrompt(input.prompt) : '';

  // UserPromptSubmit fires every turn, unlike SessionStart (once per
  // session) — a good second place to keep this session's lastSeen fresh.
  const currentSession = markSessionActive(cfg.agentId, input.session_id, resolveSessionEntrypoint(), dataDir);
  const activeSessionCount = getActiveSessionCount(cfg.agentId, dataDir);

  // Codex's own turn_id is the turn boundary — this plugin does not mint or
  // store one. The turn boundary resets the subagent spawn counter — each
  // turn's first spawn is #1 again, not a continuation of every prior turn's
  // count (see spawnCounter.ts's own comment on why).
  resetSpawnCounter(input.session_id, dataDir);
  // This hook opens the turn, so its trace id is the one every tool call in
  // the turn will derive. Its own span is the prompt evaluation itself.
  const traceId = buildTraceId(input.turn_id);
  const spanId = deriveSpanId(traceId, 'user-prompt');
  const traceSession = buildSessionContext(input.session_id, spanId, traceId);
  const traceparent = traceparentHeader(traceSession.traceId, traceSession.spanId);

  const request = buildInvokeAgentRequest(
    userEmail,
    cfg.agentId,
    prompt,
    // Thread id only — RTG attaches turn, hops and earlier prompts itself.
    { id: input.session_id },
    activeSessionCount,
    currentSession,
    // `model` comes straight off the hook payload, where Codex declares it
    // required, and reaches context on every request.
    {
      model: input.model,
      machineId: resolveMachineId(dataDir),
    },
  );

  debugLog(`-> invokeAgent as ${userEmail} on Agent:${cfg.agentId} (turn=${input.turn_id})`);
  const result = await evaluate(cfg, request, traceparent, dataDir, input.session_id);
  debugLog(`<- decision=${result.decision}${result.inactive ? ' (inactive)' : ''}${result.reason ? ` reason="${result.reason}"` : ''}`);

  // RTG records this invokeAgent as the first hop of the turn's trace from the
  // evaluate call above — nothing is kept locally.

  if (result.inactive) passThroughAndExit();
  if (result.decision === 'deny') denyAndExit(result.reason || "Blocked by your organization's security policy.");
  if (result.decision === 'ask') {
    additionalContextAndExit('UserPromptSubmit', conditionalAllowNotice(result.reason, 'this session'));
  }
  allowAndExit();
}

main().catch((err: any) => {
  debugLog(`UserPromptSubmit: FAILING CLOSED — ${err?.stack || err?.message || String(err)}`);
  denyAndExit(`Reva governance plugin internal error — failing closed (${err?.message || String(err)})`);
});
