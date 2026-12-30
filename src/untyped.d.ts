// Four libraries that bring no types: what the panel uses of each. The packages @types/bcryptjs, @types/nodemailer,
// @types/qrcode and @types/ws would replace this file.
declare module 'bcryptjs' {
  const bcrypt: {
    hash(value: string, rounds: number): Promise<string>;
    hashSync(value: string, rounds: number): string;
    compare(value: string, hash: string): Promise<boolean>;
  };
  export default bcrypt;
}

declare module 'nodemailer' {
  interface Transport { sendMail(message: object): Promise<{ messageId: string }> }
  const nodemailer: { createTransport(options: object): Transport };
  export default nodemailer;
}

declare module 'qrcode' {
  const QRCode: { toString(text: string, options: object): Promise<string> };
  export default QRCode;
}

declare module 'ws' {
  import type { EventEmitter } from 'node:events';
  /** What a message holds: bytes, in one piece or in several. */
  export type Data = Buffer | ArrayBuffer | Buffer[];
  export class WebSocket extends EventEmitter {
    static readonly CONNECTING: 0;
    static readonly OPEN: 1;
    constructor(address: string | URL, protocols?: string | string[], options?: object);
    readonly readyState: number;
    send(data: Data | string, options?: { binary?: boolean }): void;
    close(code?: number, reason?: string): void;
    terminate(): void;
    on(event: 'message', listener: (data: Data, isBinary: boolean) => void): this;
    on(event: 'open' | 'close', listener: () => void): this;
    on(event: 'error', listener: (err: Error) => void): this;
  }
  export default WebSocket;
}
