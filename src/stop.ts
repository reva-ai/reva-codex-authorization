import { truncateAssistantOutput } from './assistantOutput';
import { loadConfig } from './config';
import { debugLog } from './debug';
import { summarizeTrace } from './rtgClient';
import { readStdin } from './stdin';
import { buildTraceId } from './trace';
import { StopInput } from './types';

// Stop fires when Codex finishes a turn. That is the natural close of one
// prompt trace: evaluate already recorded the hops; summarize asks RTG to write
// the trace summary, with the turn's final assistant reply as the output.
//
// Best-effort and purely advisory: no RTG decision applies here, so this never
// blocks, never prints a hook response, and always exits 0 — a failed
// summarize, a missing token or a bad payload must not alter how the turn ends.
async function main(): Promise<void> {
  const raw = await readStdin();
  const input: StopInput = JSON.parse(raw);

  try {
    if (!input.turn_id || !input.session_id) {
      debugLog('stop: skip summarize — payload has no turn_id or session_id');
      process.exit(0);
    }
    const cfg = loadConfig();

    // Same derivation UserPromptSubmit, PreToolUse and PostToolUse use, so
    // this lands on the trace those hooks recorded.
    const traceId = buildTraceId(input.turn_id);
    const output = truncateAssistantOutput(input.last_assistant_message);
    if (!output) debugLog('stop: no assistant output available for summarize');

    const result = await summarizeTrace(cfg, {
      trace_id: traceId,
      thread_id: input.session_id,
      ...(output ? { output } : {}),
    });
    if (result.ok) {
      debugLog(
        `stop: summarize accepted for trace_id=${traceId} output_bytes=${Buffer.byteLength(output, 'utf8')}`,
      );
    } else {
      debugLog(`stop: summarize failed status=${result.status ?? 'n/a'} reason=${result.reason || 'unknown'}`);
    }
  } catch (err: any) {
    debugLog(`stop: unexpected error — continuing (${err?.message || String(err)})`);
  }

  process.exit(0);
}

main().catch(() => process.exit(0));
