// Electron smoke check: `npm run smoke`. Starts the real app with a throwaway
// profile, closes the widget window the way Alt+F4 or the window manager does,
// and fails if the app throws or loses its window.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fail = (why) => {
  console.error(`SMOKE FAIL: ${why}`);
  exit(1);
};
process.on('uncaughtException', (e) => fail(e.stack || String(e)));

// Own profile: no clash with a running widget's single-instance lock, no first-run dialog.
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ateva-smoke-'));
const cleanup = () => {
  try {
    fs.rmSync(profile, { recursive: true, force: true });
  } catch {
    // ignore cleanup error
  }
};
process.on('exit', cleanup);
function exit(code) {
  cleanup();
  app.exit(code);
}
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ askedStartAtLogin: true }));
app.setPath('userData', profile);

require('./main.js');

app.whenReady().then(() => {
  setTimeout(() => {
    const [win] = BrowserWindow.getAllWindows();
    if (!win) return fail('no window at start');
    win.close();
    setTimeout(() => {
      const [after] = BrowserWindow.getAllWindows();
      if (!after || after.isDestroyed()) return fail('closing the window destroyed it');
      if (after.isVisible()) return fail('closed window is still visible');
      console.log('SMOKE OK: close hides the window and the app keeps ticking');
      exit(0);
    }, 2500); // more than two view ticks
  }, 1500);
});
