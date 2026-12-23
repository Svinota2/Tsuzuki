const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32' || process.platform !== 'win32') return;
  const project = context.packager.projectDir;
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const icon = path.join(project, 'build', 'icon.ico');
  const editor = path.join(project, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe');
  for (const f of [exe, icon, editor]) if (!fs.existsSync(f)) throw new Error(`Missing Windows icon resource: ${f}`);
  execFileSync(editor, [exe, '--set-icon', icon], {timeout: 30000, windowsHide: true});
  console.log('Verified Windows icon resource edited before installer packaging');
};