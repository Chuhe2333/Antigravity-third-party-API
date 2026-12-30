#!/usr/bin/env node
/**
 * Register or unregister the native Antigravity 2.0 Third-Party API status &
 * management plugin into ~/.gemini/config/plugins/antigravity-third-party-api/.
 *
 * Usage:
 *   node scripts/install-plugin.mjs [--dir PATH] [--link|--copy] [--uninstall]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_SRC = path.join(REPO_ROOT, 'plugin');
const PLUGIN_MANIFEST = JSON.parse(fs.readFileSync(path.join(PLUGIN_SRC, 'plugin.json'), 'utf8'));
const PLUGIN_DIR_NAME = PLUGIN_MANIFEST.name || 'antigravity-third-party-api';

function parseArgs(argv) {
  const opts = { mode: 'link', uninstall: false, dir: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--link') opts.mode = 'link';
    else if (arg === '--copy') opts.mode = 'copy';
    else if (arg === '--uninstall') opts.uninstall = true;
    else if (arg === '--dir' && argv[i + 1]) opts.dir = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/install-plugin.mjs [--dir PATH] [--link|--copy] [--uninstall]');
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function resolvePluginsDir(override) {
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.gemini', 'config', 'plugins');
}

function existsLstat(target) {
  try {
    fs.lstatSync(target);
    return true;
  } catch (err) {
    if (err && err.code === 'ENOENT') return false;
    throw err;
  }
}

function removeExisting(target) {
  if (!existsLstat(target)) return;
  const stat = fs.lstatSync(target);
  if (stat.isSymbolicLink()) {
    fs.unlinkSync(target);
  } else {
    fs.rmSync(target, { recursive: true, force: true });
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const pluginsRoot = resolvePluginsDir(opts.dir);
  const target = path.join(pluginsRoot, PLUGIN_DIR_NAME);

  if (opts.uninstall) {
    removeExisting(target);
    console.log(`[OK] Uninstalled native plugin: ${target}`);
    return;
  }

  fs.mkdirSync(pluginsRoot, { recursive: true });
  removeExisting(target);

  if (opts.mode === 'link') {
    try {
      fs.symlinkSync(PLUGIN_SRC, target, process.platform === 'win32' ? 'junction' : 'dir');
      console.log(`[OK] Linked native plugin into Antigravity 2.0: ${target} -> ${PLUGIN_SRC}`);
    } catch (err) {
      console.warn(`[WARN] Symlink/junction failed (${err.code || err.message}), falling back to copy...`);
      opts.mode = 'copy';
    }
  }

  if (opts.mode === 'copy') {
    fs.cpSync(PLUGIN_SRC, target, { recursive: true });
    console.log(`[OK] Copied native plugin into Antigravity 2.0: ${target}`);
  }

  console.log('Restart Antigravity 2.0 to load the plugin in Plugins / Aux Pane.');
}

main();
