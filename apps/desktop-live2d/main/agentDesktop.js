const path = require('node:path');
const fs = require('node:fs/promises');
const files = require('../../runtime/agent/files');

async function openAgentTarget(payload, shell) {
  if (!payload || !shell?.openPath) throw files.fail('desktop_unavailable');
  let target;
  if (payload.app==='notepad' && process.platform==='win32' && !payload.target) {
    const system = process.env.SystemRoot || 'C:\\Windows';
    target = path.join(system,'System32','notepad.exe');
    if (!(await fs.lstat(target)).isFile()) throw files.fail('desktop_app_unavailable');
  } else if (!payload.app && typeof payload.relative==='string' && /\.(?:txt|md|csv|tsv)$/i.test(payload.relative)) {
    const verified = await files.read(payload.root,payload.relative);
    target = (await files.locate(payload.root,payload.relative)).target;
    if (target!==payload.target || verified.signature!==payload.signature) throw files.fail('preview_changed');
  } else throw files.fail('desktop_target_forbidden');
  if (await shell.openPath(target)) throw files.fail('desktop_open_failed');
  return { accepted:true };
}
module.exports = { openAgentTarget };
