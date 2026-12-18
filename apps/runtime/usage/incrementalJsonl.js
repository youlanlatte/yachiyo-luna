const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const CHUNK = 64 * 1024;
const TAIL_CHECK = 512;

function fingerprint(parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

async function runningWslRoots(configVariable, defaultDir, { homeOverride = false } = {}) {
  const run = args => exec('wsl.exe', args, { timeout: 2500, windowsHide: true });
  try {
    const { stdout } = await run(['--list', '--running', '--quiet']);
    const distros = stdout.replace(/\0/g, '').replace(/^\uFEFF/, '').split(/\r?\n/)
      .map(name => name.trim()).filter(name => /^[\w.-]+$/.test(name) && !name.startsWith('-'));
    const results = await Promise.allSettled(distros.map(async name => {
      const options = ['--distribution', name, '--exec'];
      const custom = await run([...options, 'printenv', configVariable]).catch(() => ({ stdout: '' }));
      const configured = custom.stdout.trim();
      const home = configured && !homeOverride ? configured :
        (configured || (await run([...options, 'printenv', 'HOME'])).stdout.trim()) + '/' + defaultDir;
      if (!home.startsWith('/') || home.includes('\\') || home.split('/').includes('..')) return null;
      return path.win32.join('\\\\wsl.localhost', name, ...home.split('/').filter(Boolean));
    }));
    return results.filter(result => result.status === 'fulfilled' && result.value).map(result => result.value);
  } catch {
    return [];
  }
}

async function digestTail(handle, position) {
  const length = Math.min(position, TAIL_CHECK);
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, position - length);
  return bytesRead === length ? createHash('sha256').update(buffer).digest('hex') : null;
}

async function scanJsonl(file, budget, { store, source, maxLine, initialState, parse, parseDocument, apply, mergeSnapshots, persistSnapshotState }) {
  const info = await fs.lstat(file, { bigint: true });
  if (!info.isFile()) return { imported: 0, bytes: 0 };
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev) return { imported: 0, bytes: 0 };
    const size = Number(stat.size);
    const fileKey = fingerprint([process.platform === 'win32' ? file.toLowerCase() : file]);
    const signature = [stat.dev, stat.ino, stat.birthtimeNs].map(String).join(':');
    const cursor = store.readCursor(source, fileKey);
    const modified = String(stat.mtimeNs);
    if (cursor?.signature === signature && cursor.size === size && cursor.modified === modified) {
      return { imported: 0, bytes: 0 };
    }

    const append = cursor?.signature === signature && size >= cursor.position &&
      !parseDocument && await digestTail(handle, cursor.position) === cursor.tail;
    const state = initialState(append ? cursor : null);
    let position = append ? cursor.position : 0;
    const initialPosition = position;
    let readAt = position;
    let remaining = Buffer.alloc(0);
    let skipping = false;
    const records = [];
    const buffer = Buffer.alloc(CHUNK);
    let examined = 0;
    if (parseDocument) {
      if (size > maxLine) throw new Error('Session document exceeds import limit');
      const document = Buffer.alloc(size);
      while (readAt < size) {
        const { bytesRead } = await handle.read(document, readAt, size - readAt, readAt);
        if (!bytesRead) return { imported: 0, bytes: readAt, has_more: true };
        readAt += bytesRead;
      }
      examined = readAt;
      for (const entry of parseDocument(document, state)) records.push(entry);
      position = readAt;
    }
    while (readAt < size && (examined < budget || position === initialPosition)) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, size - readAt), readAt);
      if (!bytesRead) break;
      readAt += bytesRead;
      examined += bytesRead;
      const chunk = Buffer.concat([remaining, buffer.subarray(0, bytesRead)]);
      let end;
      let start = 0;
      while ((end = chunk.indexOf(10, start)) >= 0) {
        if (!skipping && end - start <= maxLine) {
          const record = parse(chunk.subarray(start, end), state);
          if (Array.isArray(record)) { for (const entry of record) records.push(entry); }
          else if (record) records.push(record);
        }
        skipping = false;
        position = readAt - chunk.length + end + 1;
        start = end + 1;
      }
      remaining = chunk.subarray(start);
      if (skipping || remaining.length > maxLine) {
        skipping = true;
        remaining = Buffer.alloc(0);
      }
    }

    const after = await handle.stat({ bigint: true });
    if ((parseDocument && after.size !== stat.size) || after.size < stat.size || (after.size === stat.size && after.mtimeNs !== stat.mtimeNs)) {
      return { imported: 0, bytes: examined, has_more: true };
    }
    const tail = await digestTail(handle, position);
    if (tail === null) return { imported: 0, bytes: examined, has_more: true };
    const imported = store.commitImport(source, fileKey, cursor?.revision ?? 0, {
      ...state, position, signature, tail,
      size: readAt >= size ? size : null, modified
    }, records, apply, mergeSnapshots, persistSnapshotState);
    return { imported, bytes: examined, has_more: readAt < size };
  } finally {
    await handle.close();
  }
}

module.exports = { scanJsonl, runningWslRoots, fingerprint };
