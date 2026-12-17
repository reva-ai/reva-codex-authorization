"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.fetchPluginVersionWindow = fetchPluginVersionWindow;
exports.evaluate = evaluate;
exports.summarizeTrace = summarizeTrace;
const debug_1 = require("./debug");
const pluginVersion_1 = require("./pluginVersion");
const pluginVersionGate_1 = require("./pluginVersionGate");
const rtgBody_1 = require("./rtgBody");
const rtgCircuitBreaker_1 = require("./rtgCircuitBreaker");
const RTG_UNAVAILABLE = 'RTG_UNAVAILABLE';
const RTG_TIMEOUT = 'RTG_TIMEOUT';
const UNAUTHORIZED = 'UNAUTHORIZED';
const RTG_SERVER_ERROR = 'RTG_SERVER_ERROR';
const RTG_FAILED_DEPENDENCY = 'RTG_FAILED_DEPENDENCY';
const RTG_PAYLOAD_TOO_LARGE = 'RTG_PAYLOAD_TOO_LARGE';
const RTG_NOT_FOUND = 'RTG_NOT_FOUND';
// 401 is rarer and more likely to reflect a slower-moving problem (e.g.
// principal provisioning) than a transient RTG blip, so it gets a much
// longer window than anything else here — see rtgCircuitBreaker.ts.
class RtgTimeoutError extends Error {
}
function parseJson(text) {
    if (!text)
        return undefined;
    try {
        return JSON.parse(text);
    }
    catch {
        return undefined;
    }
}
function errorTypeOf(json) {
    const value = json != null && typeof json === 'object' && !Array.isArray(json) ? json.error_type : undefined;
    return typeof value === 'string' && value.trim() ? value : undefined;
}
function errorMessageOf(json) {
    if (json == null || typeof json !== 'object' || Array.isArray(json))
        return undefined;
    const contextReason = json.context?.reason;
    if (typeof contextReason === 'string' && contextReason.trim())
        return contextReason;
    for (const key of ['message', 'error', 'reason']) {
        const value = json[key];
        if (typeof value === 'string' && value.trim())
            return value;
    }
    return undefined;
}
// A 200 with body.guardrails.outcome === "conditional_allow" means the RTG
// ran synchronous guardrails and wants a human to confirm before proceeding
// — not a plain allow. Only this one outcome value is handled (confirmed by
// the user); any other/absent guardrails block still means plain allow, per
// the existing "200 is authoritative allow" contract.
function guardrailsOutcomeOf(json) {
    const guardrails = json != null && typeof json === 'object' && !Array.isArray(json) ? json.guardrails : undefined;
    if (guardrails == null || typeof guardrails !== 'object' || Array.isArray(guardrails))
        return {};
    return {
        outcome: typeof guardrails.outcome === 'string' ? guardrails.outcome : undefined,
        reason: typeof guardrails.reason === 'string' ? guardrails.reason : undefined,
    };
}
// The obligation contract (2026-11-23) that supersedes guardrailsOutcomeOf
// above: a 200 whose body carries a non-empty context.obligations[] means a
// human must confirm before proceeding — same "ask" treatment the legacy
// guardrails.outcome === "conditional_allow" signal got. Each obligation is
// { id, fulfillment, ask_details, policies[] }; ask_details is the
// human-readable reason when RTG supplied one. By design, just check
// presence/non-emptiness here, nothing fulfillment-specific — wait mode
// (the only mode these CLI plugins see) never settles an obligation
// mid-session the way a held/retried gateway call can.
function obligationsOf(json) {
    const context = json != null && typeof json === 'object' && !Array.isArray(json) ? json.context : undefined;
    const obligations = context != null && typeof context === 'object' && !Array.isArray(context) ? context.obligations : undefined;
    if (!Array.isArray(obligations) || obligations.length === 0)
        return { present: false };
    const first = obligations[0];
    const reason = first != null && typeof first === 'object' && typeof first.ask_details === 'string' && first.ask_details.trim()
        ? first.ask_details
        : undefined;
    return { present: true, reason };
}
async function postJson(cfg, url, body, traceparent, threadId) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
    try {
        let res;
        try {
            res = await fetch(url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'X-API-Origin-App': 'CODEX',
                    'X-Reva-Verification-Codes': 'CODE_USER_SCOPE',
                    ...(cfg.authorization ? { 'X-API-Token': cfg.authorization } : {}),
                    ...(cfg.policyStoreId ? { policyStoreId: cfg.policyStoreId } : {}),
                    ...(traceparent ? { traceparent } : {}),
                    // The chat itself — Codex's own session_id, unchanged for every
                    // call in the conversation. Deliberately a header of its own
                    // rather than folded into traceparent: the trace id now scopes to
                    // a single turn, so without this there would be nothing tying one
                    // turn's calls to the next turn's. RTG only; ingestion does not
                    // send it.
                    ...(threadId ? { 'X-Reva-Thread-Id': threadId } : {}),
                },
                body: JSON.stringify(body),
                signal: controller.signal,
            });
        }
        catch (err) {
            if (controller.signal.aborted) {
                throw new RtgTimeoutError(err?.message || 'RTG request timed out');
            }
            throw err;
        }
        const text = await res.text().catch(() => '');
        return { status: res.status, text, json: parseJson(text) };
    }
    finally {
        clearTimeout(timer);
    }
}
async function postToRtg(cfg, request, traceparent, threadId) {
    return postJson(cfg, cfg.rtgUrl, (0, rtgBody_1.buildRtgA2aBody)(request, pluginVersion_1.PLUGIN_VERSION), traceparent, threadId);
}
async function fetchPluginVersionWindow(cfg) {
    // Keep this short — SessionStart awaits it and must not stall startup.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(cfg.timeoutMs, 1000));
    try {
        // No X-Reva-Verification-Codes: CODE_USER_SCOPE needs a request body with
        // principal.id. getVersion is a GET with no body, so that check cannot
        // succeed here — only evaluate sends it.
        const headers = {
            'X-API-Origin-App': 'CODEX',
            ...(cfg.authorization ? { 'X-API-Token': cfg.authorization } : {}),
        };
        (0, debug_1.debugLog)(`getPluginVersion: GET ${cfg.pluginVersionUrl}`);
        const res = await fetch(cfg.pluginVersionUrl, {
            method: 'GET',
            headers,
            signal: controller.signal,
        });
        const text = await res.text().catch(() => '');
        const json = parseJson(text);
        if (res.status !== 200 || json == null || typeof json !== 'object') {
            (0, debug_1.debugLog)(`getPluginVersion: HTTP ${res.status} ${text.slice(0, 200)}`);
            return null;
        }
        const minimumSupportedVersion = typeof json.minimumSupportedVersion === 'string' ? json.minimumSupportedVersion.trim() : '';
        const currentVersion = typeof json.currentVersion === 'string' ? json.currentVersion.trim() : '';
        if (!minimumSupportedVersion || !currentVersion)
            return null;
        return { minimumSupportedVersion, currentVersion };
    }
    catch (err) {
        (0, debug_1.debugLog)(`getPluginVersion: failed — ${err?.message || String(err)}`);
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}
// Only 401 and 413 fail open here — everything else operational (404, 424,
// 5xx) now fails CLOSED (an active deny, not a silent pass-through), per
// explicit instruction: governance must hold even while Reva itself is
// erroring or unreachable, rather than degrade to "no extra governance for
// that moment." `inactive: true` is therefore only ever set on the 401/413
// branches below — everything else must reach Codex as an explicit
// deny (inactive would suppress that and let the action through).
//
// 401 additionally latches the circuit open FOR THIS SESSION
// (rtgCircuitBreaker.ts): since 401 fails OPEN (unlike everything else
// here), repeatedly hitting an unauthorized RTG would otherwise allow every
// single call for as long as the problem lasts. The latch stops the retrying
// without pretending the session is governed. It does not expire and there
// is no recovery within the session — starting a new session IS the
// recovery, and a new session always makes a real call. Nothing else here
// latches it: 404/424/5xx/429 already fail closed on every call, so there is
// no "keep allowing" window to bound.
function handleOperationalStatuses(res, cfg, pluginDataDir, sessionId) {
    if (res.status === 401) {
        const errorType = errorTypeOf(res.json) || UNAUTHORIZED;
        // Keyed by session, so one session's 401 never silences another —
        // including one started after the underlying problem was fixed.
        if (sessionId)
            (0, rtgCircuitBreaker_1.openCircuit)(sessionId, res.status, errorType, pluginDataDir);
        return {
            decision: 'deny',
            inactive: true,
            reason: `Reva authorization unavailable${errorType ? ` (${errorType})` : ''} — failing open for this request`,
            errorType,
            status: 401,
            raw: res.json ?? res.text,
        };
    }
    if (res.status === 413) {
        const errorType = errorTypeOf(res.json) || RTG_PAYLOAD_TOO_LARGE;
        return {
            decision: 'allow',
            inactive: true,
            reason: `Reva RTG rejected the request as too large (HTTP 413${errorType ? ` ${errorType}` : ''}) — failing open for this request`,
            errorType,
            status: 413,
            raw: res.json ?? res.text,
        };
    }
    if (res.status === 404) {
        const errorType = errorTypeOf(res.json) || RTG_NOT_FOUND;
        return {
            decision: 'deny',
            reason: errorMessageOf(res.json) || `Reva RTG could not resolve this request (HTTP 404${errorType ? ` ${errorType}` : ''}) — blocked while Reva is unavailable`,
            errorType,
            status: 404,
            raw: res.json ?? res.text,
        };
    }
    if (res.status === 424) {
        const errorType = errorTypeOf(res.json) || RTG_FAILED_DEPENDENCY;
        return {
            decision: 'deny',
            reason: `Reva RTG error (HTTP 424${errorType ? ` ${errorType}` : ''}) — blocked while Reva is unavailable`,
            errorType,
            status: 424,
            raw: res.json ?? res.text,
        };
    }
    if (res.status >= 500 && res.status < 600) {
        const errorType = errorTypeOf(res.json) || RTG_SERVER_ERROR;
        return {
            decision: 'deny',
            reason: `Reva RTG error (HTTP ${res.status}${errorType ? ` ${errorType}` : ''}) — blocked while Reva is unavailable`,
            errorType,
            status: res.status,
            raw: res.json ?? res.text,
        };
    }
    return undefined;
}
// A transport failure (connection refused, DNS failure, timeout — no HTTP
// response at all) gets the same fail-closed treatment as a 5xx: Reva being
// unreachable is not distinguishable from Reva being broken, and governance
// must hold either way. No circuit-breaker trip — same reasoning as 5xx/424
// above, there's no "keep allowing" window to cap since this already denies
// every time.
function handleTransportFailure(err) {
    const timedOut = err instanceof RtgTimeoutError;
    const errorType = timedOut ? RTG_TIMEOUT : RTG_UNAVAILABLE;
    const status = timedOut ? 504 : 503;
    return {
        decision: 'deny',
        reason: `Reva RTG ${errorType === RTG_TIMEOUT ? 'timed out' : 'is unavailable'} — blocked while Reva is unavailable`,
        errorType,
        status,
        raw: { error_type: errorType },
    };
}
async function evaluate(cfg, request, traceparent, pluginDataDir, threadId) {
    // With no session id there is nothing to key a latch by, so the call is
    // simply made — a 401 then fails open per-call, exactly as it would have
    // before any latch existed.
    const breaker = threadId ? (0, rtgCircuitBreaker_1.isCircuitOpen)(threadId, pluginDataDir) : { open: false };
    if (breaker.open) {
        (0, debug_1.debugLog)(`evaluate: RTG not called — circuit open for this session since ${new Date(breaker.openedAt).toISOString()} ` +
            `(HTTP ${breaker.triggeredStatus}${breaker.errorType ? ` ${breaker.errorType}` : ''}); a new session will call again`);
        return {
            decision: 'allow',
            inactive: true,
            reason: `Reva RTG is unavailable for this session (HTTP ${breaker.triggeredStatus}${breaker.errorType ? ` ${breaker.errorType}` : ''} at ${new Date(breaker.openedAt).toISOString()}) — failing open for this request`,
            errorType: breaker.errorType,
            status: breaker.triggeredStatus,
            raw: { circuitOpen: true, openedAt: breaker.openedAt },
        };
    }
    // SessionStart writes this latch via getVersion. Evaluate only reads it.
    const versionGate = (0, pluginVersionGate_1.readPluginVersionGate)(threadId, pluginDataDir);
    if (versionGate.status === 'blocked') {
        (0, debug_1.debugLog)(`evaluate: RTG not called — plugin version blocked for this session (${versionGate.errorType})`);
        return {
            decision: 'deny',
            reason: versionGate.reason,
            errorType: versionGate.errorType,
            status: 403,
            raw: { pluginVersion: pluginVersion_1.PLUGIN_VERSION, gate: 'blocked' },
        };
    }
    try {
        (0, debug_1.debugLog)(`evaluate: POST ${cfg.rtgUrl} pluginVersion=${pluginVersion_1.PLUGIN_VERSION}`);
        const res = await postToRtg(cfg, request, traceparent, threadId);
        // Logged once here, centrally, so every caller gets it for free rather
        // than each hook needing to remember to log the response itself — the
        // existing per-hook "<- decision=..." lines only summarize the outcome
        // this file already decided, not what RTG actually sent back.
        (0, debug_1.debugLog)(`evaluate: RTG responded HTTP ${res.status} ${JSON.stringify(res.json ?? res.text)}`);
        if (res.status === 200) {
            const guardrails = guardrailsOutcomeOf(res.json);
            const obligations = obligationsOf(res.json);
            if (obligations.present || guardrails.outcome === 'conditional_allow') {
                return {
                    decision: 'ask',
                    reason: obligations.reason || guardrails.reason || 'Reva governance requires manual review for this request',
                    status: 200,
                    raw: res.json,
                };
            }
            return {
                // The direct-AI HTTP contract carries policy denial as 403. A 200 is
                // therefore authoritative allow regardless of a legacy/malformed
                // decision member in its body.
                decision: 'allow',
                status: 200,
                raw: res.json,
            };
        }
        if (res.status === 403) {
            const errorType = errorTypeOf(res.json);
            if ((0, pluginVersion_1.isPluginVersionErrorType)(errorType)) {
                const versionErrorType = errorType;
                const reason = versionErrorType === pluginVersion_1.ERROR_TYPE_PLUGIN_VERSION_INVALID
                    ? (0, pluginVersion_1.invalidPluginVersionReason)()
                    : (0, pluginVersion_1.unsupportedPluginVersionReason)(pluginVersion_1.PLUGIN_VERSION);
                if (threadId)
                    (0, pluginVersionGate_1.markPluginVersionBlocked)(threadId, pluginDataDir, reason, versionErrorType);
                return {
                    decision: 'deny',
                    reason,
                    errorType: versionErrorType,
                    status: 403,
                    raw: res.json ?? res.text,
                };
            }
            // Always this fixed message on a policy deny, regardless of whatever
            // reason RTG's own response carries — per explicit instruction, the
            // end user sees a consistent, generic notice rather than RTG's
            // specific policy text. errorType is unaffected: still read from the
            // response, since that's a separate machine-readable signal, not the
            // human-facing message this instruction is about.
            return {
                decision: 'deny',
                reason: "Blocked by your organization's security policy.",
                errorType,
                status: 403,
                raw: res.json ?? res.text,
            };
        }
        const operational = handleOperationalStatuses(res, cfg, pluginDataDir, threadId);
        if (operational)
            return operational;
        // Every other status (including 429) is a real denial — e.g. policy or
        // input rejections, or rate-limiting from the RTG itself.
        return {
            decision: 'deny',
            reason: errorMessageOf(res.json) || `Reva RTG rejected the request (HTTP ${res.status}: ${res.text.slice(0, 300)})`,
            errorType: errorTypeOf(res.json),
            status: res.status,
            raw: res.json ?? res.text,
        };
    }
    catch (err) {
        (0, debug_1.debugLog)(`evaluate: RTG request failed — ${err?.message || String(err)}`);
        return handleTransportFailure(err);
    }
}
function headersForDebugLog(headers) {
    const out = { ...headers };
    if (out['X-API-Token']) {
        out['X-API-Token'] = `set (${out['X-API-Token'].length} chars)`;
    }
    return out;
}
// Best-effort: closes one prompt trace so RTG can write trace_summary from the
// hops it recorded during evaluate. Never throws into the hook — a failed
// summarize must not affect Codex.
async function summarizeTrace(cfg, body) {
    const controller = new AbortController();
    // Nothing waits on this result, so keep it short.
    const timer = setTimeout(() => controller.abort(), Math.min(cfg.timeoutMs, 5000));
    try {
        const payload = JSON.stringify(body);
        // No X-Reva-Verification-Codes: CODE_USER_SCOPE needs principal.id in the
        // body, and summarize only sends trace_id/output/thread_id. Auth is the
        // API token alone.
        const headers = {
            'Content-Type': 'application/json',
            'X-API-Origin-App': 'CODEX',
            ...(cfg.authorization ? { 'X-API-Token': cfg.authorization } : {}),
            ...(cfg.policyStoreId ? { policyStoreId: cfg.policyStoreId } : {}),
            ...(body.thread_id ? { 'X-Reva-Thread-Id': body.thread_id } : {}),
        };
        (0, debug_1.debugLog)(`summarizeTrace: POST ${cfg.summarizeUrl} headers=${JSON.stringify(headersForDebugLog(headers))} body=${payload}`);
        const res = await fetch(cfg.summarizeUrl, {
            method: 'POST',
            headers,
            body: payload,
            signal: controller.signal,
        });
        const text = await res.text().catch(() => '');
        (0, debug_1.debugLog)(`summarizeTrace: HTTP ${res.status} ${text.slice(0, 200)}`);
        if (res.status === 202)
            return { ok: true, status: 202 };
        return { ok: false, status: res.status, reason: text.slice(0, 300) };
    }
    catch (err) {
        const reason = err?.message || String(err);
        (0, debug_1.debugLog)(`summarizeTrace: failed — ${reason}`);
        return { ok: false, reason };
    }
    finally {
        clearTimeout(timer);
    }
}
