import type RFB from '@novnc/novnc';
import type { Terminal } from '@xterm/xterm';
import '../shared/icons.ts'; // the theme
import { fromServer, t } from '../shared/lang.ts';

/** What POST /api/vms/:vmid/console answers (src/console/console.ts): a text console, or a screen for noVNC. */
interface Opened {
  session: string;
  name?: string;
  /** In place of the rest, when the console cannot open. */
  error?: string;
  terminal?: boolean;
  ssh?: string | null;
  nixos?: boolean;
  password?: string;
}

const vmid = Number(new URLSearchParams(location.search).get('vmid'));
const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
const title = document.getElementById('console-title')!;
const led = document.getElementById('console-led')!;
const screen = document.getElementById('screen')!;
const cad = button('cad');
const paste = button('paste');
const reconnect = button('reconnect');
let rfb: RFB | undefined;
let term: Terminal | undefined;

function setState(text: string, cls = '') {
  title.textContent = text;
  led.className = `led ${cls}`;
}

async function connect() {
  setState(t('Connecting…'), 'busy');
  const res = await fetch(`/api/vms/${vmid}/console`, { method: 'POST', credentials: 'same-origin' });
  const data: Opened = await res.json().catch(() => ({}));
  if (!res.ok) return setState(data.error ? fromServer(data.error) : t('Could not open the console'));

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/api/console/${data.session}`;
  if (data.terminal) return openTerminal(url, data.name || t('Server {vmid}', { vmid }), data.ssh, data.nixos);
  const password = data.password ?? '';
  const novnc = await import('@novnc/novnc');
  const shown = rfb = new novnc.default(screen, url, { credentials: { password } });
  shown.scaleViewport = true;
  shown.resizeSession = false;

  shown.addEventListener('connect', () => {
    setState(data.name || t('Server {vmid}', { vmid }), 'running');
    document.title = `Console – ${data.name || vmid}`;
    cad.disabled = false;
    paste.disabled = !navigator.clipboard?.readText;
    shown.focus();
  });
  shown.addEventListener('disconnect', (e) => {
    setState((e as CustomEvent<{ clean: boolean }>).detail.clean ? t('Disconnected') : t('Connection lost'));
    reconnect.hidden = false;
    cad.disabled = paste.disabled = true;
  });
  shown.addEventListener('credentialsrequired', () => shown.sendCredentials({ password }));
}

// The same as /etc/motd in student-vendor.yaml of tiu-nix-config, which only an SSH session shows, and in English as it is:
// the console opens its own when the server starts, long before somebody looks at it.
const welcome = (ssh: string, nixos: boolean | undefined) => `
TekitUp - your educational sandbox

To connect with SSH, give your key in the panel when you choose the system,
or add it here. If it is on GitHub (change NAME):
  install -d -m 700 ~/.ssh
  curl -fsS https://github.com/NAME.keys >> ~/.ssh/authorized_keys
  chmod 600 ~/.ssh/authorized_keys
Then, from your computer: ssh ${ssh}

${nixos ? `NixOS: change /etc/nixos/configuration.nix, then sudo nixos-rebuild switch.
Its firewall only lets SSH in. For more: networking.firewall.allowedTCPPorts.`
    : 'Every port is open from the Internet, over IPv6. Security is up to you.'}
No production, no sensitive data. Network traffic is filtered and analyzed.
Abuse suspends the account.

`.replaceAll('\n', '\r\n');

// The text console of Proxmox: "0:<bytes>:<text>" types, "1:<columns>:<rows>:" sizes, "2" keeps it open.
async function openTerminal(url: string, name: string, ssh: string | null | undefined, nixos: boolean | undefined) {
  const { Terminal } = await import('@xterm/xterm');
  const font = '"JetBrains Mono Variable", monospace';
  await document.fonts.load(`16px ${font}`);
  // shortcut: a serial port has no size, so the VM believes 80x24; the text grows with the window instead.
  const fontSize = () => Math.max(6, Math.floor(Math.min(screen.clientWidth / 80 / 0.62, screen.clientHeight / 24 / 1.35)));
  const shown = term = new Terminal({ cols: 80, rows: 24, scrollback: 5000, cursorBlink: true, fontFamily: font, fontSize: fontSize() });
  shown.open(screen);
  addEventListener('resize', () => { shown.options.fontSize = fontSize(); });
  cad.hidden = true;
  paste.textContent = 'Paste';

  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  const type = (text: string) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(`0:${new TextEncoder().encode(text).length}:${text}`);
  };
  shown.onData(type);
  // Ctrl+C copies when text is selected, and interrupts otherwise. Ctrl+V is left to the browser, which pastes.
  shown.attachCustomKeyEventHandler((e) => {
    const key = e.key.toLowerCase();
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true;
    if (key === 'c' && (e.shiftKey || shown.hasSelection())) {
      e.preventDefault();
      if (shown.hasSelection()) navigator.clipboard?.writeText(shown.getSelection());
      shown.clearSelection();
      return false;
    }
    return key !== 'v';
  });

  // The VM shows nothing until a key is pressed. Ctrl+L draws the prompt again and runs nothing.
  // A login prompt only repeats it: then erase it, and Enter asks for the name again.
  let step = 'login';
  let redrawn = '';
  let heard = '';
  const text = new TextDecoder();
  socket.addEventListener('message', ({ data }: MessageEvent<ArrayBuffer>) => {
    let bytes = new Uint8Array(data);
    if (step === 'login') {
      bytes = bytes.subarray(2); // "OK"
      step = 'starting';
      socket.send('1:80:24:');
      setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('2'), 30_000);
      setState(name, 'running');
      document.title = `Console – ${name}`;
      paste.disabled = !navigator.clipboard?.readText;
      shown.focus();
    }
    const said = text.decode(bytes, { stream: true });
    if (step === 'starting') heard += said;
    if (step === 'starting' && heard.includes('starting serial terminal')) {
      step = 'redraw';
      type('\x0c');
    } else if (step === 'redraw' && said) {
      if (!redrawn) setTimeout(greet, 200);
      redrawn += said;
      return;
    }
    shown.write(bytes);
  });
  // A screen cleared for one line is the prompt of a shell: the message goes above it. Not in a program such as vim.
  function greet() {
    step = 'open';
    if (redrawn === '\x0c') type('\x7f\r');
    if (redrawn === '^L') type('\x7f');
    // NixOS leaves an empty line above its prompt.
    const [, clear, prompt] = /^((?:\x1b\[[0-3]?[HJ])+)[\r\n]*([^\n]*)$/.exec(redrawn) ?? [];
    shown.write(ssh && clear && prompt && !/\x1b\[\d*;?\d*H/.test(prompt) ? clear + welcome(ssh, nixos) + prompt : redrawn);
  }
  socket.addEventListener('close', ({ code }) => {
    setState(code === 4002 ? t('Opened in another window') : t('Disconnected'));
    reconnect.hidden = false;
    paste.disabled = true;
  });
}

cad.addEventListener('click', () => rfb?.sendCtrlAltDel());
reconnect.addEventListener('click', () => location.reload());

// Types clipboard text key by key; useful for pasting passwords into a login prompt.
paste.addEventListener('click', async () => {
  const text = await navigator.clipboard.readText().catch(() => '');
  if (term) { term.paste(text); return term.focus(); }
  if (!rfb) return;
  for (const ch of text.slice(0, 2000)) {
    const cp = ch.codePointAt(0)!;
    const keysym = ch === '\n' ? 0xff0d : cp < 0x100 ? cp : 0x01000000 + cp;
    rfb.sendKey(keysym);
  }
  rfb.focus();
});

document.getElementById('fullscreen')!.addEventListener('click', () => {
  // In full screen, Chromium also gives Ctrl+W, Ctrl+T and Ctrl+N to the terminal. TypeScript does not know this lock.
  const { keyboard } = navigator as Navigator & { keyboard?: { lock?(): Promise<void> } };
  document.documentElement.requestFullscreen?.().then(() => keyboard?.lock?.()).catch(() => {});
  term?.focus();
});

connect().catch((err) => setState(err.message));
