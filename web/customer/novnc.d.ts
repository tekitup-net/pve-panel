// noVNC comes without types: what console.ts uses of it.
declare module '@novnc/novnc' {
  export default class RFB extends EventTarget {
    constructor(target: HTMLElement, url: string, options?: { credentials?: { password: string } });
    scaleViewport: boolean;
    resizeSession: boolean;
    focus(): void;
    sendCredentials(credentials: { password: string }): void;
    sendCtrlAltDel(): void;
    sendKey(keysym: number): void;
  }
}
