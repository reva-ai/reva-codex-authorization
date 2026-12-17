import * as fs from 'node:fs';
import * as path from 'node:path';

// Plugin PROTOCOL version — same as the Codex marketplace plugin version
// (.codex-plugin/plugin.json). Sent as evaluate.pluginVersion; compared
// against the RTG's minimum supported and current versions from getVersion.
function loadPluginVersion(): string {
  const candidates = [
    path.join(__dirname, '..', '..', '.codex-plugin', 'plugin.json'), // dist/src → package root
    path.join(__dirname, '..', '.codex-plugin', 'plugin.json'), // src → package root
    path.join(__dirname, '..', '..', 'package.json'),
    path.join(__dirname, '..', 'package.json'),
  ];
  for (const file of candidates) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const version = typeof raw?.version === 'string' ? raw.version.trim() : '';
      if (version) return version.replace(/^v/i, '');
    } catch {
      // try next
    }
  }
  return '1.0.0';
}

export const PLUGIN_VERSION = loadPluginVersion();

// Gateway alias — same path against a local gateway and the hosted API.
export const PLUGIN_VERSION_PATH = '/pdp/ai/access/ai/plugin/version';

export const ERROR_TYPE_PLUGIN_VERSION_UNSUPPORTED = 'PLUGIN_VERSION_UNSUPPORTED';
export const ERROR_TYPE_PLUGIN_VERSION_INVALID = 'PLUGIN_VERSION_INVALID';
export const ERROR_TYPE_PLUGIN_VERSION_REQUIRED = 'PLUGIN_VERSION_REQUIRED';

export interface PluginVersionWindow {
  minimumSupportedVersion: string;
  currentVersion: string;
}

export function isPluginVersionErrorType(errorType: string | undefined): boolean {
  return (
    errorType === ERROR_TYPE_PLUGIN_VERSION_UNSUPPORTED ||
    errorType === ERROR_TYPE_PLUGIN_VERSION_INVALID ||
    errorType === ERROR_TYPE_PLUGIN_VERSION_REQUIRED
  );
}

export function unsupportedPluginVersionReason(
  pluginVersion: string,
  window?: PluginVersionWindow,
): string {
  if (window?.minimumSupportedVersion) {
    return (
      `Your current version ${pluginVersion} is outdated. ` +
      `Please update it to at least the minimum supported version ${window.minimumSupportedVersion}.`
    );
  }
  return `Your current version ${pluginVersion} is outdated. Please update the plugin.`;
}

export function invalidPluginVersionReason(): string {
  return 'Reva Security plugin version is invalid. Reinstall or update the plugin.';
}

type Semver = { major: number; minor: number; patch: number };

function parseSemver(raw: string): Semver | undefined {
  const value = raw.trim().replace(/^[vV]/, '');
  const parts = value.split('.');
  if (parts.length !== 3) return undefined;
  const nums: number[] = [];
  for (const part of parts) {
    if (!part || (part.length > 1 && part.startsWith('0')) || !/^\d+$/.test(part)) return undefined;
    nums.push(Number(part));
  }
  return { major: nums[0], minor: nums[1], patch: nums[2] };
}

function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

/**
 * Returns true when pluginVersion is at or above the minimum supported version.
 *
 * There is no upper bound. A plugin release newer than Reva's `currentVersion`
 * is supported, so releasing the plugin never has to wait for a Reva deploy that
 * raises it; `currentVersion` is informational only. An unparseable version, on
 * either side, is not supported.
 */
export function isPluginVersionSupported(pluginVersion: string, window: PluginVersionWindow): boolean {
  const plugin = parseSemver(pluginVersion);
  const msp = parseSemver(window.minimumSupportedVersion);
  if (!plugin || !msp) return false;
  return compareSemver(plugin, msp) >= 0;
}
