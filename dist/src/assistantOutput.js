"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.truncateAssistantOutput = truncateAssistantOutput;
// RTG's FinalizeRequest truncates output at FieldMaxBytes (16 KiB). Stay under
// that so summarize is not rejected as invalid.
const MAX_OUTPUT_BYTES = 16 * 1024;
/** Truncate to RTG's stored-output budget (UTF-8 byte length). */
function truncateAssistantOutput(text) {
    const trimmed = (text || '').trim();
    if (!trimmed)
        return '';
    const buf = Buffer.from(trimmed, 'utf8');
    if (buf.length <= MAX_OUTPUT_BYTES)
        return trimmed;
    // Cut on a character boundary: a slice that ends inside a multi-byte
    // character would decode to U+FFFD, which re-encodes as 3 bytes and could
    // push the result back over the limit.
    let end = MAX_OUTPUT_BYTES;
    while (end > 0 && (buf[end] & 0xc0) === 0x80)
        end--;
    return buf.subarray(0, end).toString('utf8');
}
