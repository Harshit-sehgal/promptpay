const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  nativeImage,
  powerMonitor,
  screen,
  ipcMain,
  dialog,
  globalShortcut,
} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { RULES, isPresent, initialState, step } = require('./view-rules');
const { buildDesktopEntry } = require('./autostart');

const SIZE = {
  width: 280,
  height: 420,
  minWidth: 240,
  minHeight: 300,
  maxWidth: 400,
  maxHeight: 700,
};
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
let settings = {
  alwaysOnTop: true,
  startAtLogin: false,
  askedStartAtLogin: false,
  bounds: null,
  views: 0,
  viewTimes: [],
};
let win;
let tray;
let viewState;
let quitting = false;
let loaded = false;
let tickTimer;
let saveTimer;
const GLOBAL_KEY = 'CommandOrControl+Shift+Space';
let globalKeyOk = false;

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      if (typeof raw.alwaysOnTop === 'boolean') settings.alwaysOnTop = raw.alwaysOnTop;
      if (typeof raw.startAtLogin === 'boolean') settings.startAtLogin = raw.startAtLogin;
      if (typeof raw.askedStartAtLogin === 'boolean') {
        settings.askedStartAtLogin = raw.askedStartAtLogin;
      }
      if (
        raw.bounds &&
        typeof raw.bounds === 'object' &&
        !Array.isArray(raw.bounds) &&
        Number.isFinite(raw.bounds.x) &&
        Number.isFinite(raw.bounds.y) &&
        Number.isFinite(raw.bounds.width) &&
        Number.isFinite(raw.bounds.height)
      ) {
        settings.bounds = {
          x: raw.bounds.x,
          y: raw.bounds.y,
          width: raw.bounds.width,
          height: raw.bounds.height,
        };
      }
      if (typeof raw.views === 'number' && Number.isFinite(raw.views) && raw.views >= 0) {
        settings.views = Math.floor(raw.views);
      }
      if (Array.isArray(raw.viewTimes)) {
        const now = Date.now();
        settings.viewTimes = raw.viewTimes.filter(
          (t) => typeof t === 'number' && Number.isFinite(t) && t <= now,
        );
      }
    }
  } catch {
    // first run or unreadable file: keep defaults
  } finally {
    loaded = true;
  }
}
function save() {
  // Write then rename, so a crash mid-write cannot leave a half file that wipes settings.
  const file = settingsFile();
  const tmp = `${file}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
    try {
      fs.renameSync(tmp, file);
    } catch (err) {
      if (err && (err.code === 'EEXIST' || err.code === 'EPERM')) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          // ignore
        }
        fs.renameSync(tmp, file);
      } else {
        throw err;
      }
    }
  } catch (err) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // ignore
    }
    console.error('Failed to save widget settings:', err);
  }
}

const fits = (b) =>
  screen
    .getAllDisplays()
    .some(
      ({ workArea: w }) =>
        b.x >= w.x && b.y >= w.y && b.x + 40 <= w.x + w.width && b.y + 40 <= w.y + w.height,
    );

/** Saved spot and size, unless no screen holds it any more (monitor unplugged): then bottom-right. */
function startBounds() {
  const b = settings.bounds;
  if (b && fits(b)) {
    const clamp = (v, min, max, d) => Math.min(max, Math.max(min, v || d));
    // A widget, not a window: never reopen huge (an old maximized or tiled size).
    return {
      x: b.x,
      y: b.y,
      width: clamp(b.width, SIZE.minWidth, SIZE.maxWidth, SIZE.width),
      height: clamp(b.height, SIZE.minHeight, SIZE.maxHeight, SIZE.height),
    };
  }
  const w = screen.getPrimaryDisplay().workArea;
  return {
    width: SIZE.width,
    height: SIZE.height,
    x: w.x + w.width - SIZE.width - 24,
    y: w.y + w.height - SIZE.height - 24,
  };
}

function applyOnTop() {
  // 'screen-saver' level keeps it above full-screen apps where the OS allows.
  win.setAlwaysOnTop(settings.alwaysOnTop, 'screen-saver');
  win.setVisibleOnAllWorkspaces(settings.alwaysOnTop, { visibleOnFullScreen: true });
}

function setStartAtLogin(on) {
  settings.startAtLogin = on;
  if (process.platform === 'linux') {
    // Electron's login-item API is macOS/Windows only; Linux uses an XDG autostart file.
    const dir = path.join(
      process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'),
      'autostart',
    );
    const file = path.join(dir, 'ateva-widget-demo.desktop');
    if (on) {
      const content = buildDesktopEntry({
        execPath: process.execPath,
        appPath: app.getAppPath(),
        isPackaged: app.isPackaged,
      });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, content);
    } else {
      fs.rmSync(file, { force: true });
    }
  } else {
    app.setLoginItemSettings({ openAtLogin: on });
  }
  save();
}

function buildTrayMenu() {
  tray.setContextMenu(
    Menu.buildFromTemplate([
      {
        label: 'Show / hide widget',
        click: toggle,
        accelerator: globalKeyOk ? GLOBAL_KEY : undefined,
        registerAccelerator: false,
      },
      {
        label: 'Keep on top',
        type: 'checkbox',
        checked: settings.alwaysOnTop,
        click: (i) => {
          settings.alwaysOnTop = i.checked;
          applyOnTop();
          save();
        },
      },
      {
        label: 'Start at login',
        type: 'checkbox',
        checked: settings.startAtLogin,
        click: (i) => {
          try {
            setStartAtLogin(i.checked);
          } catch (err) {
            console.error('Failed to update start at login:', err);
          }
        },
      },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
}

function show() {
  if (!fits(win.getBounds())) win.setBounds(startBounds()); // its screen went away while hidden
  win.show();
  win.focus(); // keyboard works straight away
}
function toggle() {
  if (win.isVisible()) win.hide();
  else show();
}

function trayIcon() {
  // 16x16 round dot drawn in code, so the demo ships no image files.
  const px = Buffer.alloc(16 * 16 * 4);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      const d = Math.hypot(x - 7.5, y - 7.5);
      const a = Math.max(0, Math.min(1, 7 - d)); // soft edge
      px.set([0xff, 0x7a, 0x00, Math.round(a * 255)], (y * 16 + x) * 4); // BGRA: #007aff
    }
  }
  return nativeImage.createFromBitmap(px, { width: 16, height: 16 });
}

function observe() {
  const focused = win.isFocused();
  return {
    // Without Keep on top another window can cover the card, so only a focused widget counts then.
    visible: win.isVisible() && !win.isMinimized() && (settings.alwaysOnTop || focused),
    locked: powerMonitor.getSystemIdleState(RULES.idleLimitS) === 'locked',
    idleS: powerMonitor.getSystemIdleTime(),
    focused,
  };
}

function start() {
  load();
  win = new BrowserWindow({
    ...startBounds(),
    minWidth: SIZE.minWidth,
    minHeight: SIZE.minHeight,
    maxWidth: SIZE.maxWidth,
    maxHeight: SIZE.maxHeight,
    frame: false,
    maximizable: false,
    fullscreenable: false,
    transparent: true, // rounded corners come from the page
    backgroundColor: '#00000000',
    hasShadow: true,
    resizable: true,
    skipTaskbar: true,
    title: 'Ateva widget',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  // The page is local only: never navigate away or open new windows.
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  applyOnTop();

  // Closing (Alt+F4, the window manager) hides the widget; only Quit in the tray ends the app.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });

  const keepBounds = () => {
    if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) return;
    settings.bounds = win.getBounds();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500); // survives a kill, not just a clean quit
  };
  win.on('move', keepBounds);
  win.on('resize', keepBounds);
  screen.on('display-removed', () => {
    if (win && !win.isDestroyed() && !fits(win.getBounds())) win.setBounds(startBounds());
  });

  tray = new Tray(trayIcon());
  tray.setToolTip('Ateva widget (demo)');
  tray.on('click', toggle);

  ipcMain.on('hide', (event) => {
    if (win && !win.isDestroyed() && event.sender === win.webContents) {
      win.hide();
    }
  });
  // One key from any app, like Spotlight. Fails quietly where the desktop refuses it (some Wayland setups).
  globalKeyOk = globalShortcut.register(GLOBAL_KEY, toggle);
  buildTrayMenu();
  ipcMain.handle('info', (event) => {
    if (!win || win.isDestroyed() || event.sender !== win.webContents) {
      return { globalKey: null };
    }
    return {
      globalKey: globalKeyOk
        ? process.platform === 'darwin'
          ? '⌘ ⇧ Space'
          : 'Ctrl Shift Space'
        : null,
    };
  });

  // Restore this hour's counted views, so restarting the app does not reset the hourly cap.
  viewState = initialState(Date.now(), settings.viewTimes);
  tickTimer = setInterval(() => {
    if (win.isDestroyed()) return;
    const o = observe();
    const r = step(viewState, o, Date.now());
    viewState = r.state;
    if (r.qualified) {
      settings.views += 1;
      settings.viewTimes = viewState.viewTimes;
      save();
    }
    if (process.env.ATEVA_DEMO_LOG)
      console.log(
        JSON.stringify({
          ...o,
          presentS: viewState.presentS,
          views: settings.views,
          bounds: win.getBounds(),
        }),
      );
    win.webContents.send('tick', {
      card: viewState.card,
      present: isPresent(o),
      idleS: o.idleS,
      locked: o.locked,
      focused: o.focused,
      onTop: settings.alwaysOnTop,
      capped: viewState.viewTimes.length >= RULES.maxViewsPerHour,
      presentS: viewState.presentS,
      counted: viewState.counted,
      views: settings.views,
      rules: RULES,
    });
  }, 1000);

  if (!settings.askedStartAtLogin) {
    dialog
      .showMessageBox({
        type: 'question',
        message: 'Start the Ateva widget when you log in?',
        detail: 'You can change this any time from the tray icon.',
        buttons: ['Yes', 'No'],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (quitting) return;
        settings.askedStartAtLogin = true;
        try {
          setStartAtLogin(response === 0);
        } catch (err) {
          console.error('Failed to configure start at login:', err);
          save();
        }
        buildTrayMenu();
      })
      .catch(() => {});
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit(); // another copy runs; it shows its window (see 'second-instance')
} else {
  app.on('second-instance', () => win && !win.isDestroyed() && show());
  app.on('will-quit', () => {
    clearInterval(tickTimer);
    clearTimeout(saveTimer);
    tray?.destroy();
    tray = undefined;
    globalShortcut.unregisterAll();
  });
  app.on('before-quit', () => {
    quitting = true;
    if (loaded) save();
  });
  app.on('window-all-closed', (e) => e.preventDefault()); // lives in the tray
  app.whenReady().then(start);
}
