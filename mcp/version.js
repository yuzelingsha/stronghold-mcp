// Official rooms share the game engine. Their data, bounds and content acknowledgements are per version.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const BASE_VERSION = 'act2autochess';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const record = x => x && typeof x === 'object' && !Array.isArray(x);

export function versionInfo(welcome, id) {
  const offered = welcome?.versions?.find(v => v.id === id);
  return { id, cs: offered?.cs ?? (id === BASE_VERSION ? welcome?.content?.vanilla : null),
    label: offered?.label ?? (id === BASE_VERSION ? '第二期下半' : id), family: offered?.family };
}

export function selectedVersion({ last, welcome }) {
  const room = last?.['room.state'];
  const frame = room ?? last?.['m.public'] ?? last?.['m.result'];
  // Only the empty lobby uses the welcome default. Legacy game frames omit 第二期下半.
  const id = frame ? frame.version ?? BASE_VERSION : welcome?.versions?.find(v => v.default)?.id ?? BASE_VERSION;
  const info = versionInfo(welcome, id);
  if (room?.content?.vanilla !== false && room?.content?.cs) info.cs = room.content.cs;
  return info;
}

export function roomModeId(room) {
  if (room?.content?.modeId || room?.modeId) return room.content?.modeId ?? room.modeId;
  if (!room?.difficulty || !['solo', 'coop'].includes(room.mode)) return null;
  return 'mode_' + (room.mode === 'solo' ? 'single_' : 'multi_') + room.difficulty.toLowerCase();
}

export async function getBytes(origin, path, cookie, fetchImpl = fetch) {
  const url = new URL(path, origin);
  if (url.origin !== new URL(origin).origin) throw new Error('Unexpected game content origin');
  const response = await fetchImpl(url, {
    headers: cookie ? { Cookie: cookie } : undefined, redirect: 'manual', signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Could not load ${url.pathname} (HTTP ${response.status})`);
  return Buffer.from(await response.arrayBuffer());
}

function checkManifest(index, id, cs) {
  if (index?.v !== 1 || index.cs !== cs || index.version !== id || index.vanilla !== true
    || !Array.isArray(index.plugins) || index.plugins.length || !record(index.settings) || Object.keys(index.settings).length
    || !record(index.data) || !record(index.simFiles) || !hex(index.sim) || typeof index.app !== 'string') {
    throw new Error(`Unexpected manifest for ${id}`);
  }
  // shared/plugins/identity.js: canonical keys in lexical order, excluding presentation overlays.
  const data = {};
  for (const name of Object.keys(index.data).sort()) {
    const file = index.data[name];
    if (!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name) || !hex(file?.sha256)) throw new Error('Invalid version data entry');
    data[name] = file.sha256;
  }
  const files = Object.keys(index.simFiles).sort().map(path => [path, index.simFiles[path]]);
  if (hash(JSON.stringify(files)) !== index.sim ||
    hash(JSON.stringify({ app: index.app, data, plugins: [], settings: {}, sim: index.sim, v: 1 })) !== cs) {
    throw new Error(`Inconsistent content identity for ${id}`);
  }
}

async function loadSet({ id, cs }, origin, cookie, root, fetchImpl) {
  if (!hex(cs) || !/^act\d+autochess(?:@V\d+(?:_\d+)*)?$/.test(id)) throw new Error('Unknown official version or missing content id');
  const base = `/cs/${cs.slice(0, 16)}/`;
  const slug = id.toLowerCase().replace('@', '-');
  const get = path => getBytes(origin, path, cookie, fetchImpl);
  const index = JSON.parse(await get(base + 'index.json'));
  checkManifest(index, id, cs);
  const checked = async (file, path, local) => {
    if (file?.url?.split('?')[0] !== path || !hex(file.sha256) || !Number.isSafeInteger(file.bytes)) {
      throw new Error(`Invalid game file entry: ${path}`);
    }
    // A configured installation can lag behind the game. Only reuse byte-identical local records.
    const valid = buf => buf && buf.length === file.bytes && hash(buf) === file.sha256;
    let bytes = local ? await readFile(local).catch(() => null) : null;
    if (!valid(bytes)) {
      bytes = await get(file.url);
      if (!valid(bytes)) throw new Error(`Game data changed during load: ${path}`);
    }
    return JSON.parse(bytes);
  };
  const pending = Object.entries(index.data);
  const data = {};
  const worker = async () => {
    while (pending.length) {
      const [name, file] = pending.pop();
      data[name] = await checked(file, `/data/versions/${slug}/${name}.json`, root && join(root, 'versions', slug, name + '.json'));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  const bounds = await checked(index.bounds?.official, base + 'bounds/official.json');
  if (bounds?.v !== 1 || data.config?.version?.id !== id) throw new Error(`Version data mismatch for ${id}`);
  return { id, cs, index, data, bounds };
}

// Keep each player's data scoped to their configured game origin and active content. Never cache a failure.
export function versionLoader(client, { env = process.env, fetchImpl = fetch } = {}) {
  let current;
  return (which = selectedVersion(client)) => {
    const root = env.STRONGHOLD_DATA_DIR?.trim();
    const key = JSON.stringify([client.httpUrl, root, which.id, which.cs]);
    if (current?.key !== key) {
      const origin = client.httpUrl;
      const request = client.ensureAuthCookie().then(cookie => loadSet(which, origin, cookie, root, fetchImpl));
      current = { key, request };
      request.catch(() => { if (current?.request === request) current = null; });
    }
    return current.request;
  };
}

export function attachVersionReady(client) {
  let pending;
  const seat = room => [...(room.seats ?? []), ...(room.spectators ?? [])].find(s => s?.playerId === client.playerId);
  const reset = () => { pending = null; client.contentError = null; };
  for (const event of ['room.left', 'socket.close']) client.on(event, reset);
  client.ensureRoomContent = () => {
    const room = client.last['room.state'];
    const { id, cs } = selectedVersion(client);
    if (!room || id === BASE_VERSION || room.content?.vanilla !== true || room.content.version !== id) return;
    const status = seat(room)?.content;
    if (!status || status === 'ready') return;
    const key = JSON.stringify([room.code, id, cs]);
    if (pending?.key === key) return pending.request;
    const socket = client.ws;
    const stillHere = () => client.connected && client.ws === socket && pending?.request === request
      && client.last['room.state']?.content?.cs === cs && client.last['room.state']?.code === room.code;
    const request = (async () => {
      let failure;
      try { await client.loadVersion({ id, cs }); } catch (error) { failure = error; }
      if (!stillHere()) throw new Error('Room changed during content loading');
      if (!failure || status !== 'failed') {
        await client.action('room.contentReady', { cs, ok: !failure }, {
          beforeSend() { if (!stillHere()) throw new Error('Room changed during content loading'); },
        });
      }
      if (failure) throw failure;
    })();
    pending = { key, request };
    request.catch(error => {
      if (stillHere()) client.contentError = error.message;
    }).finally(() => { if (pending?.request === request) pending = null; });
    return request;
  };
  client.on('room.state', room => {
    if (pending && pending.key !== JSON.stringify([room.code, room.version, room.content?.cs])) reset();
    if (seat(room)?.content !== 'failed') client.contentError = null;
    if (seat(room)?.content === 'loading') client.ensureRoomContent();
  });
}
