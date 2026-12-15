// Desktop Entry spec: escape " ` $ \ inside quotes, then double every backslash
// (the general string escape runs first when read), and double %.
// Both escape layers are folded into one lookup so each character is escaped
// once. Control characters (\r, \n, \0) are rejected to prevent entry injection.
const DESKTOP_EXEC_ESCAPES = {
  '\\': '\\\\\\\\',
  '"': '\\\\"',
  '`': '\\\\`',
  $: '\\\\$',
  '%': '%%',
};

function quoteDesktopExecArg(arg) {
  const value = String(arg ?? '');
  if (/[\r\n\0]/.test(value)) {
    throw new Error('Refusing XDG autostart entry with control characters in executable path');
  }
  return `"${value.replace(/[\\"`$%]/g, (c) => DESKTOP_EXEC_ESCAPES[c])}"`;
}

function buildDesktopEntry({ execPath, appPath, isPackaged }) {
  const exec = isPackaged
    ? quoteDesktopExecArg(execPath)
    : `${quoteDesktopExecArg(execPath)} ${quoteDesktopExecArg(appPath)}`;
  return `[Desktop Entry]\nType=Application\nName=Ateva widget (demo)\nExec=${exec}\nX-GNOME-Autostart-enabled=true\n`;
}

module.exports = { buildDesktopEntry, quoteDesktopExecArg };
