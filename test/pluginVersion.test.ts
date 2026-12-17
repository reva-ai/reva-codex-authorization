import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isPluginVersionSupported, PluginVersionWindow } from '../src/pluginVersion';

const window: PluginVersionWindow = { minimumSupportedVersion: '2.0.0', currentVersion: '2.0.0' };

test('a plugin at the minimum supported version is supported', () => {
  assert.equal(isPluginVersionSupported('2.0.0', window), true);
});

test('a plugin below the minimum supported version is not supported', () => {
  assert.equal(isPluginVersionSupported('1.9.9', window), false);
  assert.equal(isPluginVersionSupported('1.0.4', window), false);
});

test('a plugin newer than Reva\'s currentVersion is supported: there is no upper bound', () => {
  assert.equal(isPluginVersionSupported('2.0.1', window), true);
  assert.equal(isPluginVersionSupported('2.1.0', window), true);
  assert.equal(isPluginVersionSupported('3.0.0', window), true);
});

test('currentVersion does not affect the result', () => {
  const unparseable: PluginVersionWindow = { minimumSupportedVersion: '2.0.0', currentVersion: 'not-a-version' };
  assert.equal(isPluginVersionSupported('2.1.0', unparseable), true);
});

test('a leading v is ignored, and an invalid version is not supported', () => {
  assert.equal(isPluginVersionSupported('v2.1.0', window), true);
  assert.equal(isPluginVersionSupported('2.1', window), false);
  assert.equal(isPluginVersionSupported('latest', window), false);
  assert.equal(isPluginVersionSupported('2.1.0', { minimumSupportedVersion: '', currentVersion: '2.0.0' }), false);
});
