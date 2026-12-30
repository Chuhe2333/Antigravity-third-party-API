#!/usr/bin/env node
/**
 * Register or unregister the stateful Antigravity Third-Party API status &
 * one-click re-inject extension into Antigravity's extensions directory.
 *
 * Usage:
 *   node scripts/install-extension.mjs [--dir PATH] [--link|--copy] [--uninstall]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT_SRC = path.join(REPO_ROOT, 'extension');
const EXT_PKG = JSON.parse(fs.readFileSync(path.join(EXT_SRC, 'package.json'), 'utf8'));
const EXT_DIR_NAME = `${EXT_PKG.publisher}.${EXT_PKG.name}-${EXT_PKG.version}`;

function parseArgs(argv) {
  const opts = { mode: 'link', uninstall: false, dir: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--link') opts.mode = 'link';
    else if (arg === '--copy') opts.mode = 'copy';
    else if (arg === '--uninstall') opts.uninstall = true;
    else if (arg === '--dir' && argv[i + 1]) opts.dir = argv[++i];
    else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/install-extension.mjs [--dir PATH] [--link|--copy] [--uninstall]');
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function resolveExtensionsDir(override) {
  if (override) return path.resolve(override);
  return path.join(os.homedir(), '.antigravity', 'extensions');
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
  const extRoot = resolveExtensionsDir(opts.dir);
  const target = path.join(extRoot, EXT_DIR_NAME);

  if (opts.uninstall) {
    removeExisting(target);
    console.log(`[OK] Uninstalled extension: ${target}`);
    return;
  }

  fs.mkdirSync(extRoot, { recursive: true });
  removeExisting(target);

  if (opts.mode === 'link') {
    try {
      fs.symlinkSync(EXT_SRC, target, process.platform === 'win32' ? 'junction' : 'dir');
      console.log(`[OK] Linked extension into Antigravity: ${target} -> ${EXT_SRC}`);
    } catch (err) {
      console.warn(`[WARN] Symlink/junction failed (${err.code || err.message}), falling back to copy...`);
      opts.mode = 'copy';
    }
  }

  if (opts.mode === 'copy') {
    fs.cpSync(EXT_SRC, target, { recursive: true });
    fs.writeFileSync(
      path.join(target, 'repo-path.json'),
      JSON.stringify({ repoPath: REPO_ROOT }, null, 2) + '\n',
      'utf8',
    );
    console.log(`[OK] Copied extension into Antigravity: ${target}`);
    console.log(`[OK] Saved repoPath reference: ${REPO_ROOT}`);
  }

  console.log('Restart or reload Antigravity window to activate the status bar item.');
}

main();
