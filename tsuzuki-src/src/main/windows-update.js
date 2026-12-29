// Coordinated installer hand-off. A successful spawn is not proof of installation.
// Keep Electron open until the *verified installer* has completed its preflight,
// acknowledged our unique request, and can wait for this app to quit normally.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const READY_TIMEOUT_MS = 5 * 60 * 1000;
const HANDOFF_PREFIX = 'Tsuzuki-Update-';

function createWindowsUpdate({ app, onState, fsImpl = fs, spawnImpl = spawn,
                               now = Date.now, timeoutMs = READY_TIMEOUT_MS,
                               pollMs = 100, quitDelayMs = 100 }) {
  let active = null;
  let generation = 0;
  function run(file, expected) {
    if (active) return active;
    const runId = ++generation;
    active = new Promise((resolve) => {
      let dir, child, interval, quitTimer, quitting = false, settled = false, finished = false;
      const cleanup = () => {
        if (interval) clearInterval(interval);
        if (quitTimer) clearTimeout(quitTimer);
        if (dir) {
          // Remove only the two files created by this request, not the contents
          // of any pre-existing directory.
          for (const name of ['request', 'ready']) {
            try { fsImpl.unlinkSync(path.join(dir, name)); } catch {}
          }
          try { fsImpl.rmdirSync(dir); } catch {}
        }
      };
      const finish = (error) => {
        if (runId !== generation || finished) return;
        finished = true;
        cleanup();
        active = null;
        if (error === 'sha256') onState({ status: 'error', error });
        else if (error) onState({ status: 'ready', installError: error });
        if (!settled) {
          settled = true;
          resolve(error ? { ok: false, error } : { ok: true, restarting: true });
        }
      };
      // Defer work until after active has been assigned (also catches sync errors).
      queueMicrotask(() => {
        const hash = String(expected || '').trim().toLowerCase();
        if (!/^[a-f0-9]{64}$/.test(hash)) return finish('sha256');
        try {
          // Validate again immediately before launching; the downloaded file may
          // have been changed or removed since the original download.
          const actual = crypto.createHash('sha256').update(fsImpl.readFileSync(file)).digest('hex');
          if (actual !== hash) return finish('sha256');
          const token = crypto.randomBytes(16).toString('hex');
          const requestDir = path.join(app.getPath('temp'), HANDOFF_PREFIX + token);
          fsImpl.mkdirSync(requestDir);
          dir = requestDir;
          fsImpl.writeFileSync(path.join(dir, 'request'), token, { flag: 'wx' });
          onState({ status: 'installing', installError: null });
          child = spawnImpl(file, ['/S'], {
            detached: true,
            stdio: 'ignore',
            // These flags are local environment, not part of a remote command.
            // NSIS validates the token and checks its target against our exe.
            env: {
              ...process.env,
              TSUZUKI_UPDATE_TOKEN: token,
              TSUZUKI_UPDATE_PID: String(process.pid),
              TSUZUKI_UPDATE_EXE: app.getPath('exe'),
            },
          });
          let spawned = false;
          child.once('spawn', () => { spawned = true; child.unref(); });
          child.once('error', () => finish('installer-start'));
          child.once('exit', () => {
            // If app.quit() was vetoed, restore the retry UI when installer
            // times out. Don't blindly relaunch the old executable.
            finish('installer-exit');
          });
          const start = now();
          interval = setInterval(() => {
            if (quitting || finished || runId !== generation) return;
            if (now() - start >= timeoutMs) {
              // Removing request prevents a delayed installer from acquiring
              // permission to proceed after the app has reported a timeout.
              return finish('installer-timeout');
            }
            if (!spawned) return;
            try {
              if (fsImpl.readFileSync(path.join(dir, 'ready'), 'utf8') !== token) return;
            } catch { return; }
            quitting = true;
            settled = true;
            resolve({ ok: true, restarting: true });
            quitTimer = setTimeout(() => app.quit(), quitDelayMs);
          }, pollMs);
        } catch { finish('installer-start'); }
      });
    });
    return active;
  }
  return { run, isActive: () => active !== null };
}

module.exports = { createWindowsUpdate };
