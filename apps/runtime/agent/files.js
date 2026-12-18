const fs = require('node:fs/promises');
const { constants: flags } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const maximum = 64 * 1024;
const textFiles = /\.(?:md|txt|csv|json|yaml|yml|log|tsv)$/i;
const secret = /(?:^\.|^credentials?(?:\.|$)|^secrets?(?:\.|$)|api[_-]?key|password|token|^id_(?:rsa|ed25519|ecdsa)|\.(?:key|pem|pfx|kdbx|p12|lnk|url|exe|ps1|bat|cmd|vbs|js|msi|hta|com|scf|reg)$|^(?:appdata|application data|windows|etc|proc|sys|programdata|node_modules|browser|chrome|edge|firefox|auth|cookies)(?:$|\.))/i;
const secretText = /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|"type"\s*:\s*"service_account"|-----BEGIN [\w ]*PRIVATE KEY-----|(?:password|api[_ -]?key|secret|access[_ -]?token)\s*[:=]\s*["']?[^\s,"']{4,}|\b(?:sk-|ghp_|xox[baprs]-)[\w-]{12,}/i;
const fail = code => Object.assign(new Error(code),{ code });

function relative(value, allowDot = false) {
  if (allowDot && value === '.') return [];
  if (typeof value !== 'string' || value.length > 240) throw fail('invalid_path');
  const pieces = value.split('/');
  if (pieces.some(part => !part || part === '.' || part === '..' || part !== part.trim() ||
      /[\\:\x00-\x1f*?"<>|~]|\.$/.test(part) || secret.test(part) ||
      /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) throw fail('path_forbidden');
  return pieces;
}
function same(left,right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
const identity = stat => [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs,stat.nlink];
const digest = value => createHash('sha256').update(value).digest('hex');

async function rootScope(input) {
  if (typeof input !== 'string' || !path.isAbsolute(input) || /^[\\/]{2}/.test(input)) throw fail('invalid_root');
  const actual = await fs.realpath(input);
  if (!same(path.normalize(input),actual) || same(path.parse(actual).root,actual) ||
      actual.slice(path.parse(actual).root.length).split(path.sep).some(part=>secret.test(part))) throw fail('root_forbidden');
  const stat = await fs.lstat(actual);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw fail('root_forbidden');
  return { path:actual, dev:stat.dev, ino:stat.ino };
}

async function locate(root,name,{ missing=false, directory=false }={}) {
  const scope = await rootScope(root.path);
  if (scope.dev !== root.dev || scope.ino !== root.ino) throw fail('root_changed');
  const pieces = relative(name,directory);
  let target = root.path;
  let stat;
  for (let i=0;i<pieces.length;i++) {
    target = path.join(target,pieces[i]);
    stat = await fs.lstat(target).catch(error=>{ if(error.code==='ENOENT' && missing && i===pieces.length-1) return null; throw error; });
    if (!stat) return { target, stat:null };
    if (stat.isSymbolicLink() || !same(await fs.realpath(target),target) ||
        (i < pieces.length-1 && !stat.isDirectory())) throw fail('path_forbidden');
  }
  stat ??= await fs.lstat(target);
  if (directory ? !stat.isDirectory() : (!stat.isFile() || stat.nlink !== 1)) throw fail('path_forbidden');
  return { target, stat };
}

async function read(root,name,signal) {
  if (!textFiles.test(name)) throw fail('file_type_forbidden');
  const { target,stat } = await locate(root,name);
  if (stat.size > maximum) throw fail('file_too_large');
  const handle = await fs.open(target,flags.O_RDONLY | (flags.O_NOFOLLOW || 0));
  try {
    const actual = await handle.stat();
    if (JSON.stringify(identity(actual)) !== JSON.stringify(identity(stat))) throw fail('file_changed');
    const buffer = Buffer.alloc(maximum+1);
    const { bytesRead } = await handle.read(buffer,0,buffer.length,0);
    signal?.throwIfAborted();
    if (bytesRead > maximum ||
        JSON.stringify(identity(await handle.stat())) !== JSON.stringify(identity((await locate(root,name)).stat)))
      throw fail('file_changed');
    let text;
    try { text = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,bytesRead)); }
    catch { throw fail('unsupported_encoding'); }
    if (text.includes('\0') || secretText.test(text)) throw fail('sensitive_file');
    return { text, signature:digest(buffer.subarray(0,bytesRead)), bytes:bytesRead };
  } finally { await handle.close(); }
}

async function list(root,name,query,signal) {
  const { target,stat } = await locate(root,name,{directory:true});
  const dir = await fs.opendir(target);
  const result = [];
  try {
    for (let scanned=0;scanned<200;scanned++) {
      signal?.throwIfAborted();
      const row = await dir.read();
      if (!row) break;
      try { relative(row.name); } catch { continue; }
      if (row.isSymbolicLink() || !(row.isDirectory() || row.isFile()) ||
          (query && !row.name.toLowerCase().includes(query.toLowerCase()))) continue;
      result.push({ name:row.name,type:row.isDirectory() ? 'directory':'file' });
      if (result.length===60) break;
    }
  } finally { await dir.close(); }
  if (JSON.stringify(identity((await locate(root,name,{directory:true})).stat)) !== JSON.stringify(identity(stat)))
    throw fail('directory_changed');
  return { items:result };
}

async function preview(root,name,args,text,signal) {
  const source = args.path;
  if (!textFiles.test(source) || (args.destination && !textFiles.test(args.destination))) throw fail('file_type_forbidden');
  const create = name === 'fs_create_file';
  const old = create ? null : await read(root,source,signal);
  const destination = args.destination || source;
  if (create || args.destination) {
    if ((await locate(root,destination,{missing:true})).stat) throw fail('target_exists');
  }
  const next = name === 'fs_delete_file' ? null : text ?? old?.text;
  if (next !== null && (typeof next !== 'string' || next.includes('\0') ||
      Buffer.byteLength(next)>maximum || secretText.test(next))) throw fail('invalid_output');
  return { source, destination, before:old?.text ?? null, after:next,
    sourceHash:old?.signature ?? null, outputHash:next === null ? null : digest(next) };
}

async function writeExclusive(root, name, text, signal, check = () => {}) {
  const { target,stat } = await locate(root,name,{missing:true});
  if (stat) throw fail('target_exists');
  signal?.throwIfAborted();
  check();
  const handle = await fs.open(target,'wx',0o600);
  try {
    await handle.writeFile(text,'utf8');
    await handle.sync();
  } finally { await handle.close(); }
}

async function commit(root,name,args,approved,signal,check) {
  const current = await preview(root,name,args,approved.after,signal);
  if (JSON.stringify(current) !== JSON.stringify(approved)) throw fail('preview_changed');
  const { source,destination,after,outputHash } = current;
  if (name==='fs_create_file' || name==='fs_copy_file' || name==='fs_move_file') {
    const temp = path.posix.join(path.posix.dirname(destination),`yachiyo-stage-${randomUUID()}.txt`);
    await writeExclusive(root,temp,after,signal,check);
    const from = (await locate(root,temp)).target;
    try {
      const { target,stat } = await locate(root,destination,{missing:true});
      if (stat) throw fail('target_exists');
      signal?.throwIfAborted();
      check();
      await fs.link(from,target);
    } finally {
      await fs.unlink(from);
    }
  }
  if (name==='fs_write_file') {
    const temp = path.posix.join(path.posix.dirname(destination),`yachiyo-stage-${randomUUID()}.txt`);
    await writeExclusive(root,temp,after,signal,check);
    const from = (await locate(root,temp)).target;
    try {
      const before = await read(root,source,signal);
      if (before.signature !== current.sourceHash) throw fail('preview_changed');
      const to = (await locate(root,destination)).target;
      signal?.throwIfAborted();
      check();
      await fs.rename(from,to);
    } catch(error) {
      const staged = await locate(root,temp,{missing:true}).catch(()=>null);
      if (staged?.stat) await fs.unlink(staged.target).catch(()=>{});
      throw error;
    }
  }
  if (after !== null && (await read(root,destination)).signature !== outputHash) throw fail('verification_failed');
  if (name==='fs_delete_file' || name==='fs_move_file') {
    const old = await read(root,source,signal);
    if (old.signature !== current.sourceHash) throw fail('preview_changed');
    const { target } = await locate(root,source);
    signal?.throwIfAborted();
    check();
    await fs.unlink(target);
    if ((await locate(root,source,{missing:true})).stat) throw fail('verification_failed');
  }
  return { path:destination, hash:outputHash, verified:true };
}
module.exports = { rootScope, locate, read, list, preview, commit, relative, digest, maximum, fail };
