import '/shared/icons.js'; // the theme
const vmid = Number(new URLSearchParams(location.search).get('vmid'));
const title = document.getElementById('console-title');
const led = document.getElementById('console-led');
const cad = document.getElementById('cad');
const paste = document.getElementById('paste');
const reconnect = document.getElementById('reconnect');
let rfb;
let term;

function setState(text, cls = '') {
  title.textContent = text;
  led.className = `led ${cls}`;
}

async function connect() {
  setState('Connecting…', 'busy');
  const res = await fetch(`/api/vms/${vmid}/console`, { method: 'POST', credentials: 'same-origin' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return setState(data.error || 'Could not open the console');

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const url = `${proto}://${location.host}/api/console/${data.session}`;
  if (data.terminal) return openTerminal(url, data.name || `Server ${vmid}`, data.ssh, data.nixos);
  const { default: RFB } = await import('/novnc/core/rfb.js');
  rfb = new RFB(document.getElementById('screen'), url, {
    credentials: { password: data.password },
  });
  rfb.scaleViewport = true;
  rfb.resizeSession = false;

  rfb.addEventListener('connect', () => {
    setState(data.name || `Server ${vmid}`, 'running');
    document.title = `Console – ${data.name || vmid}`;
    cad.disabled = false;
    paste.disabled = !navigator.clipboard?.readText;
    rfb.focus();
  });
  rfb.addEventListener('disconnect', (e) => {
    setState(e.detail.clean ? 'Disconnected' : 'Connection lost');
    reconnect.hidden = false;
    cad.disabled = paste.disabled = true;
  });
  rfb.addEventListener('credentialsrequired', () => rfb.sendCredentials({ password: data.password }));
}

// The same as /etc/motd in student-vendor.yaml of tiu-nix-config, which only an SSH session shows:
// the console opens its own when the server starts, long before somebody looks at it.
const welcome = (ssh, nixos) => `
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
async function openTerminal(url, name, ssh, nixos) {
  const { Terminal } = await import('/xterm/xterm.mjs');
  const screen = document.getElementById('screen');
  const font = '"JetBrains Mono Variable", monospace';
  await document.fonts.load(`16px ${font}`);
  // shortcut: a serial port has no size, so the VM believes 80x24; the text grows with the window instead.
  const fontSize = () => Math.max(6, Math.floor(Math.min(screen.clientWidth / 80 / 0.62, screen.clientHeight / 24 / 1.35)));
  term = new Terminal({ cols: 80, rows: 24, scrollback: 5000, cursorBlink: true, fontFamily: font, fontSize: fontSize() });
  term.open(screen);
  addEventListener('resize', () => { term.options.fontSize = fontSize(); });
  cad.hidden = true;
  paste.textContent = 'Paste';

  const socket = new WebSocket(url);
  socket.binaryType = 'arraybuffer';
  const type = (text) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(`0:${new TextEncoder().encode(text).length}:${text}`);
  };
  term.onData(type);
  // Ctrl+C copies when text is selected, and interrupts otherwise. Ctrl+V is left to the browser, which pastes.
  term.attachCustomKeyEventHandler((e) => {
    const key = e.key.toLowerCase();
    if (e.type !== 'keydown' || !e.ctrlKey || e.altKey) return true;
    if (key === 'c' && (e.shiftKey || term.hasSelection())) {
      e.preventDefault();
      if (term.hasSelection()) navigator.clipboard?.writeText(term.getSelection());
      term.clearSelection();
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
  socket.addEventListener('message', ({ data }) => {
    let bytes = new Uint8Array(data);
    if (step === 'login') {
      bytes = bytes.subarray(2); // "OK"
      step = 'starting';
      socket.send('1:80:24:');
      setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('2'), 30_000);
      setState(name, 'running');
      document.title = `Console – ${name}`;
      paste.disabled = !navigator.clipboard?.readText;
      term.focus();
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
    term.write(bytes);
  });
  // A screen cleared for one line is the prompt of a shell: the message goes above it. Not in a program such as vim.
  function greet() {
    step = 'open';
    if (redrawn === '\x0c') type('\x7f\r');
    if (redrawn === '^L') type('\x7f');
    // NixOS leaves an empty line above its prompt.
    const [, clear, prompt] = /^((?:\x1b\[[0-3]?[HJ])+)[\r\n]*([^\n]*)$/.exec(redrawn) ?? [];
    const shell = ssh && clear && prompt && !/\x1b\[\d*;?\d*H/.test(prompt);
    term.write(shell ? clear + welcome(ssh, nixos) + prompt : redrawn);
  }
  socket.addEventListener('close', ({ code }) => {
    setState(code === 4002 ? 'Opened in another window' : 'Disconnected');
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
  for (const ch of text.slice(0, 2000)) {
    const cp = ch.codePointAt(0);
    const keysym = ch === '\n' ? 0xff0d : cp < 0x100 ? cp : 0x01000000 + cp;
    rfb.sendKey(keysym);
  }
  rfb.focus();
});

document.getElementById('fullscreen').addEventListener('click', () => {
  // In full screen, Chromium also gives Ctrl+W, Ctrl+T and Ctrl+N to the terminal.
  document.documentElement.requestFullscreen?.().then(() => navigator.keyboard?.lock?.()).catch(() => {});
  term?.focus();
});

connect().catch((err) => setState(err.message));
