const path = require('node:path');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');
exports.default = async function afterPack(context) {
  if (context.electronPlatformName === 'linux') {
    // Normalize vendor zip modes before creating an archive or a root-owned /opt installation.
    function normalize(dir) {
      fs.chmodSync(dir, 0o755);
      for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const name = path.join(dir, entry.name);
        if (entry.isDirectory()) normalize(name);
        else if (entry.isFile()) fs.chmodSync(name, (fs.statSync(name).mode & 0o111) ? 0o755 : 0o644);
      }
    }
    normalize(context.appOutDir);
    return;
  }
  if (context.electronPlatformName !== 'win32' || process.platform !== 'win32') return;
  const project = context.packager.projectDir;
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`);
  const icon = path.join(project, 'build', 'icon.ico');
  const editor = path.join(project, 'node_modules', 'electron-winstaller', 'vendor', 'rcedit.exe');
  for (const f of [exe, icon, editor]) if (!fs.existsSync(f)) throw new Error(`Missing Windows icon resource: ${f}`);
  const version = context.packager.appInfo.version;
  execFileSync(editor, [exe, '--set-icon', icon, '--set-file-version', version, '--set-product-version', version, '--set-version-string', 'ProductName', 'Tsuzuki', '--set-version-string', 'FileDescription', 'Tsuzuki', '--set-version-string', 'InternalName', 'Tsuzuki', '--set-version-string', 'OriginalFilename', 'Tsuzuki.exe'], {timeout: 30000, windowsHide: true});
  console.log('Verified Windows icon resource edited before installer packaging');
};