/**
 * Live-зеркало v4-журнала DSH (#034): читает только дописанные zstd-кадры и
 * отдаёт новые user/assistant-сообщения. Один писатель — владелец session.lock;
 * VS Code при занятой сессии остаётся read-only (см. docs/adr/0003).
 */

import { zstdDecompressSync } from 'node:zlib';

import { splitZstdFrames } from '../sessions/store';

export interface LiveMessage {
  readonly sessionId: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly at: string;
}

export interface LiveLogPorts {
  readonly filePath: string;
  readonly sessionId: string;
  readonly readFile: (filePath: string) => Promise<Buffer>;
  readonly stat: (filePath: string) => Promise<{ readonly size: number }>;
  readonly now?: (() => Date) | undefined;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') {
    return content;
  }
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((part) => {
      if (typeof part === 'string') {
        return part;
      }
      if (typeof part === 'object' && part !== null) {
        const text = (part as { text?: unknown }).text;
        return typeof text === 'string' ? text : '';
      }
      return '';
    })
    .join('')
    .trim();
}

function frameMessages(line: string, sessionId: string, at: string): LiveMessage[] {
  let frame: Record<string, unknown>;
  try {
    frame = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return [];
  }
  const type = frame['type'];
  if (type !== 'user/message' && type !== 'assistant/message') {
    return [];
  }
  const data = (frame['data'] ?? {}) as Record<string, unknown>;
  const text = textOf(data['content']);
  if (text === '') {
    return [];
  }
  return [
    {
      sessionId,
      role: type === 'user/message' ? 'user' : 'assistant',
      text,
      at
    }
  ];
}

/**
 * Инкрементальный tail. `start()` запоминает текущий размер (история не
 * считается новой), `poll()` возвращает только дописанные сообщения.
 * Неполный zstd-кадр остаётся в буфере до следующего poll.
 */
export class LiveSessionLog {
  readonly #ports: LiveLogPorts;
  #offset = 0;
  #started = false;

  constructor(ports: LiveLogPorts) {
    this.#ports = ports;
  }

  get offset(): number {
    return this.#offset;
  }

  async start(): Promise<void> {
    const stats = await this.#ports.stat(this.#ports.filePath).catch(() => ({ size: 0 }));
    this.#offset = stats.size;
    this.#started = true;
  }

  async poll(): Promise<LiveMessage[]> {
    if (!this.#started) {
      await this.start();
      return [];
    }
    const buffer = await this.#ports.readFile(this.#ports.filePath).catch(() => Buffer.alloc(0));
    if (buffer.length < this.#offset) {
      // файл пересоздан/усечён — читаем с начала
      this.#offset = 0;
    }
    if (buffer.length === this.#offset) {
      return [];
    }
    const tail = buffer.subarray(this.#offset);
    const frames = splitZstdFrames(tail);
    if (frames.length === 0) {
      return [];
    }
    const now = (this.#ports.now?.() ?? new Date()).toISOString();
    const messages: LiveMessage[] = [];
    let consumed = 0;
    for (const frame of frames) {
      let text: string;
      try {
        text = zstdDecompressSync(frame).toString('utf8');
      } catch {
        // кадр ещё не дописан целиком — оставляем с этого места
        break;
      }
      consumed += frame.length;
      for (const line of text.split(/\r?\n/)) {
        if (line.trim() !== '') {
          messages.push(...frameMessages(line, this.#ports.sessionId, now));
        }
      }
    }
    this.#offset += consumed;
    return messages;
  }
}

/** Можно ли писать в сессию: lock принадлежит приложению — только read-only. */
export function writeDecision(
  locked: boolean
): { readonly canWrite: boolean; readonly message: string | null } {
  return locked
    ? {
        canWrite: false,
        message:
          'Сессия занята приложением DSH — запись запрещена, доступна read-only история. Закройте её в приложении, чтобы продолжить здесь.'
      }
    : { canWrite: true, message: null };
}
