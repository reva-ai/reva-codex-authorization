"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const assistantOutput_1 = require("./assistantOutput");
const config_1 = require("./config");
const debug_1 = require("./debug");
const rtgClient_1 = require("./rtgClient");
const stdin_1 = require("./stdin");
const trace_1 = require("./trace");
// Stop fires when Codex finishes a turn. That is the natural close of one
// prompt trace: evaluate already recorded the hops; summarize asks RTG to write
// the trace summary, with the turn's final assistant reply as the output.
//
// Best-effort and purely advisory: no RTG decision applies here, so this never
// blocks, never prints a hook response, and always exits 0 — a failed
// summarize, a missing token or a bad payload must not alter how the turn ends.
async function main() {
    const raw = await (0, stdin_1.readStdin)();
    const input = JSON.parse(raw);
    try {
        if (!input.turn_id || !input.session_id) {
            (0, debug_1.debugLog)('stop: skip summarize — payload has no turn_id or session_id');
            process.exit(0);
        }
        const cfg = (0, config_1.loadConfig)();
        // Same derivation UserPromptSubmit, PreToolUse and PostToolUse use, so
        // this lands on the trace those hooks recorded.
        const traceId = (0, trace_1.buildTraceId)(input.turn_id);
        const output = (0, assistantOutput_1.truncateAssistantOutput)(input.last_assistant_message);
        if (!output)
            (0, debug_1.debugLog)('stop: no assistant output available for summarize');
        const result = await (0, rtgClient_1.summarizeTrace)(cfg, {
            trace_id: traceId,
            thread_id: input.session_id,
            ...(output ? { output } : {}),
        });
        if (result.ok) {
            (0, debug_1.debugLog)(`stop: summarize accepted for trace_id=${traceId} output_bytes=${Buffer.byteLength(output, 'utf8')}`);
        }
        else {
            (0, debug_1.debugLog)(`stop: summarize failed status=${result.status ?? 'n/a'} reason=${result.reason || 'unknown'}`);
        }
    }
    catch (err) {
        (0, debug_1.debugLog)(`stop: unexpected error — continuing (${err?.message || String(err)})`);
    }
    process.exit(0);
}
main().catch(() => process.exit(0));
