import assert from 'node:assert/strict';
import { test } from 'node:test';
import { truncateAssistantOutput } from '../src/assistantOutput';

test('null, undefined and blank text become an empty string', () => {
  assert.equal(truncateAssistantOutput(null), '');
  assert.equal(truncateAssistantOutput(undefined), '');
  assert.equal(truncateAssistantOutput('   \n  '), '');
});

test('text within 16 KiB is kept whole, trimmed', () => {
  assert.equal(truncateAssistantOutput('  all done \n'), 'all done');
  const exactly = 'x'.repeat(16 * 1024);
  assert.equal(truncateAssistantOutput(exactly), exactly);
});

test('longer text is cut to 16 KiB of UTF-8 bytes', () => {
  const out = truncateAssistantOutput('x'.repeat(16 * 1024 + 500));
  assert.equal(Buffer.byteLength(out, 'utf8'), 16 * 1024);
});

test('the limit is in bytes, not characters', () => {
  // 3 bytes per character: 6000 of them is 18000 bytes, over the limit.
  const out = truncateAssistantOutput('€'.repeat(6000));
  assert.ok(Buffer.byteLength(out, 'utf8') <= 16 * 1024);
  assert.ok(out.length < 6000);
});

test('a cut never lands inside a multi-byte character — no replacement characters', () => {
  // 16384 is not a multiple of 3, so a naive byte slice of a euro-sign run
  // ends mid-character.
  const out = truncateAssistantOutput('€'.repeat(6000));
  assert.ok(!out.includes('\uFFFD'));
  assert.equal(out, '€'.repeat(out.length));
});
