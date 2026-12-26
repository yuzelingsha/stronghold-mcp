/** Durable settlement summaries. Each result owns one file so two MCP processes can finish together. */
import { createHash, randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { reflectionSchema } from './reflection.js';
import { playerReviewSchema } from './player-review.js';
import { pendingLogSchema, restorePending } from './pending-log.js';

export const HISTORY_LIMIT = 12;
// A late writeback gets a full history window without changing the actual
// settlement time or the key used for atomic publication.
export const newestFirst = (a, b) => (b.reviewed_at ?? b.settled_at) - (a.reviewed_at ?? a.settled_at)
  || b.id.localeCompare(a.id);
const versionId = /^act\d+autochess(?:@V\d+(?:_\d+)*)?$/;
const fileName = /^\d{13}-\d{8}T\d{6}Z-[0-9a-f]{6}\.json$/;
const gameId = z.string().max(128).regex(/^[a-zA-Z0-9_.@-]+$/);
const count = z.number().nullable();

// Only the three bounded player lessons and their condition can carry prose.
// No chat, player details, credentials or raw frames are collected here.
const summary = z.object({
  id: z.string().regex(/^\d{8}T\d{6}Z-[0-9a-f]{6}$/),
  settled_at: z.number().int().positive(),
  reviewed_at: z.number().int().positive().optional(),
  version: z.string().max(80).regex(versionId),
  version_label: z.string().regex(/^第[一二三四五六七八九十0-9]+期[上下]半$/).catch(undefined),
  content: z.string().regex(/^[a-f0-9]{64}$/),
  mode: gameId, difficulty: gameId.nullable(), stage: gameId.nullable(), band: gameId,
  victory: z.boolean().nullable(), rounds_passed: count, leaks: count, autoplay: z.boolean(),
  bonds: z.array(z.object({ id: gameId, layers: count })).max(2),
  reflection: reflectionSchema.optional(),
  player_review: playerReviewSchema.optional(),
  worst_round: z.object({
    round: z.number().int(), lp_lost: z.number(), level: count, deployed: count, cap: count, leaks: count,
    enemies: z.array(z.object({ id: gameId, count: z.number() })).max(2),
  }).nullable(),
});

function children(path) {
  try { return readdirSync(path, { withFileTypes: true }); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

const filename = row => row.settled_at + '-' + row.id + '.json';
const failure = error => error?.code ?? 'INVALID_SUMMARY';
const pendingName = name => name + '.pending';

// A settlement has a large pending record OR a compact completed record.
// If the process stopped between publishing and unlinking, completion wins.
function records(dir) {
  const rows = new Map();
  for (const item of children(dir)) {
    if (!item.isFile()) continue;
    const name = item.name.replace(/\.pending$/, '');
    if (!fileName.test(name)) continue;
    if (!rows.has(name) || name === item.name) rows.set(name, item.name);
  }
  return [...rows.entries()].sort(([a], [b]) => a < b ? 1 : a > b ? -1 : 0);
}

function load(dir, file, version) {
  const raw = JSON.parse(readFileSync(join(dir, file), 'utf8'));
  const row = summary.parse(raw);
  if (row.version !== version || filename(row) !== file.replace(/\.pending$/, '')) throw new Error('Mismatched settlement');
  return { row, raw };
}

export function openExperience(client, env) {
  const http = env.MCP_TRANSPORT === 'http';
  const profile = env.STRONGHOLD_EXPERIENCE_PROFILE?.trim();
  const configured = env.STRONGHOLD_EXPERIENCE_DIR?.trim();
  // HTTP sessions have no individual login within a shared deployment.
  // Only the operator can opt the service into using a common profile.
  if (configured === 'off' || (http && !profile)) return { status: { scope: 'session' } };
  const status = { scope: http ? 'shared' : 'local', read_error: null, write_error: null };
  let root;
  try {
    const url = new URL(client.wsUrl);
    const account = (http && env.MCP_HTTP_USER) || client.authUser || '';
    const scope = [status.scope, url.origin, url.pathname, account, profile || 'default'];
    const key = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    const state = env.XDG_STATE_HOME || env.LOCALAPPDATA || join(homedir(), '.local', 'state');
    root = resolve(configured || join(state, 'stronghold-mcp', 'experience'), 'v1', key);
  } catch (error) {
    return { status: { scope: 'session', read_error: failure(error) } };
  }

  const readErrors = new Map();
  function readStatus(version, error) {
    if (error) readErrors.set(version, failure(error));
    else readErrors.delete(version);
    status.read_error = readErrors.values().next().value ?? null;
  }
  function versions() {
    try {
      const ids = children(root).filter(item => item.isDirectory() && versionId.test(item.name)).map(item => item.name);
      readStatus(null);
      return ids;
    } catch (error) { readStatus(null, error); return []; }
  }

  // Cache by physical file so another session's completed review supersedes
  // an open pending record immediately, even on coarse-grained file systems.
  const cache = new Map();
  function read(version) {
    if (!versionId.test(version)) return [];
    const dir = join(root, version);
    const entries = [];
    try {
      const names = records(dir);
      readStatus(version);
      const previous = cache.get(version);
      const current = new Map();
      for (const [, name] of names) {
        try {
          const file = join(dir, name);
          const { ino, size, mtimeMs } = statSync(file);
          const old = previous?.get(name);
          const row = old && old.ino === ino && old.size === size && old.mtimeMs === mtimeMs
            ? old.row : load(dir, name, version).row;
          current.set(name, { row, ino, size, mtimeMs });
          entries.push(row);
        } catch (error) {
          if (error.code !== 'ENOENT') readStatus(version, error);
        }
      }
      cache.set(version, current);
    } catch (error) { readStatus(version, error); }
    return entries.sort(newestFirst).slice(0, HISTORY_LIMIT);
  }

  // Oldest unfinished settlement first across all versions, independent of
  // the 12-row history window. Never trust an id or a path supplied by a tool.
  let cachedTask;
  function resume() {
    try {
      const candidates = [];
      for (const item of children(root)) {
        if (!item.isDirectory() || !versionId.test(item.name)) continue;
        const dir = join(root, item.name);
        for (const [name, file] of records(dir)) {
          if (name !== file) candidates.push({ dir, version: item.name, file });
        }
      }
      candidates.sort((a, b) => a.file.localeCompare(b.file));
      delete status.pending_error;
      for (const { dir, version, file } of candidates) {
        try {
          const path = join(dir, file);
          if (cachedTask?.path === path) return cachedTask.task;
          const { row, raw } = load(dir, file, version);
          if (row.player_review) throw new Error('Unexpected completed review');
          const task = restorePending(row, pendingLogSchema.parse(raw.pending));
          cachedTask = { path, task };
          return task;
        } catch (error) {
          if (error.code !== 'ENOENT') status.pending_error = failure(error);
        }
      }
      cachedTask = null;
    } catch (error) { status.pending_error = failure(error); }
    return null;
  }

  function completed(entry) {
    try {
      const { row } = load(join(root, entry.version), filename(entry), entry.version);
      return row.player_review ?? null;
    } catch (error) {
      if (error.code !== 'ENOENT') status.pending_error = failure(error);
      return null;
    }
  }

  function save(entry, pending) {
    let dir;
    try {
      const row = summary.parse(entry);
      dir = join(root, row.version);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const name = filename(row);
      if (pending) row.pending = pendingLogSchema.parse(pending);
      const temp = join(dir, '.' + randomUUID() + '.tmp');
      try {
        writeFileSync(temp, JSON.stringify(row), { flag: 'wx', mode: 0o600, flush: true });
        if (row.player_review) {
          // Publish the complete draft only once. A concurrent session cannot
          // replace it. No lock or lease is left behind by a crashed process.
          linkSync(temp, join(dir, name));
        } else {
          renameSync(temp, join(dir, pending ? pendingName(name) : name));
        }
      } finally { rmSync(temp, { force: true }); }
      status.write_error = null;
    } catch (error) { status.write_error = failure(error); return false; }
    // Pruning is separate from the write receipt. A locked older result does
    // not mean the current review was lost.
    try {
      if (entry.player_review) rmSync(join(dir, pendingName(filename(entry))), { force: true });
      const closed = records(dir).filter(([name, file]) => file === name);
      if (closed.length > HISTORY_LIMIT) {
        const rows = closed.map(([name]) => load(dir, name, entry.version).row).sort(newestFirst);
        for (const old of rows.slice(HISTORY_LIMIT)) {
          // Also reap a pending copy left by a crash during completion.
          rmSync(join(dir, pendingName(filename(old))), { force: true });
          rmSync(join(dir, filename(old)), { force: true });
        }
      }
      delete status.cleanup_error;
    } catch (error) { status.cleanup_error = failure(error); }
    return true;
  }
  return { status, versions, read, save, resume, completed };
}
