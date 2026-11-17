/**
 * Read-only чтение хранилища сессий DSH (#025):
 * `~/.dsh/sessions/<encoded-cwd>/<session>/session.v4.jsonl.zstd`.
 *
 * Модуль не пишет на диск и не мигрирует данные. zstd-логи состоят из
 * нескольких кадров (по кадру на строку) — Node zstd API читает только первый
 * кадр, поэтому кадры разделяются вручную (`splitZstdFrames`).
 */

import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { zstdDecompressSync } from 'node:zlib';

import type { DshSessionSummary } from '@dsh-vscode/protocol';

/** Закодированный cwd: `/a/b` → `--a-b--` (как в DSH). */
export function encodeWorkspacePath(workspacePath: string): string {
  return `-${workspacePath.replace(/[\\/]/g, '-')}--`;
}

export interface StoredSession {
  readonly summary: DshSessionSummary;
  readonly createdAt: string;
  readonly path: string;
  readonly messageCount: number;
}

export interface StoredSessionMessage {
  readonly role: 'user' | 'assistant' | 'system';
  readonly text: string;
}

export interface StoredSessionTranscript {
  readonly id: string;
  readonly messages: readonly StoredSessionMessage[];
}

export interface StoreScanResult {
  readonly sessions: readonly StoredSession[];
  readonly warnings: readonly string[];
}

export interface SessionStoreOptions {
  readonly root?: string | undefined;
  /** Порты для тестов. */
  readonly readFile?: ((filePath: string) => Promise<Buffer>) | undefined;
  readonly readdir?: ((directory: string) => Promise<readonly string[]>) | undefined;
  readonly stat?:
    | ((filePath: string) => Promise<{ readonly mtimeMs: number; readonly size: number }>)
    | undefined;
}

interface CacheEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly session: StoredSession;
  readonly transcript: StoredSessionTranscript;
}

const MAGIC = 0xfd2fb528;

/** Разделяет буфер на zstd-кадры (multi-frame JSONL-логи DSH). */
export function splitZstdFrames(buffer: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  let offset = 0;
  while (offset + 4 <= buffer.length) {
    if (buffer.readUInt32LE(offset) !== MAGIC) {
      break;
    }
    let position = offset + 4;
    const descriptor = buffer[position] ?? 0;
    position += 1;
    const fcsFlag = descriptor >> 6;
    const singleSegment = ((descriptor >> 5) & 1) === 1;
    const checksum = ((descriptor >> 2) & 1) === 1;
    const dictFlag = descriptor & 3;
    if (!singleSegment) {
      position += 1;
    }
    position += [0, 1, 2, 4][dictFlag] ?? 0;
    const fcsSize = singleSegment ? (fcsFlag === 0 ? 1 : [1, 2, 4, 8][fcsFlag] ?? 8) : fcsFlag === 0 ? 0 : [0, 2, 4, 8][fcsFlag] ?? 8;
    position += fcsSize;
    let last = false;
    while (!last && position + 3 <= buffer.length) {
      const header = buffer.readUIntLE(position, 3);
      position += 3;
      last = (header & 1) === 1;
      const type = (header >> 1) & 3;
      const size = header >> 3;
      position += type === 1 ? 1 : size;
    }
    if (checksum) {
      position += 4;
    }
    if (position > buffer.length) {
      break;
    }
    frames.push(buffer.subarray(offset, position));
    offset = position;
  }
  return frames;
}

function decompressFrames(buffer: Buffer): string[] {
  const lines: string[] = [];
  for (const frame of splitZstdFrames(buffer)) {
    try {
      const text = zstdDecompressSync(frame).toString('utf8');
      for (const line of text.split('\n')) {
        if (line.trim() !== '') {
          lines.push(line);
        }
      }
    } catch {
      // Битый кадр пропускаем, остальные строки сохраняем.
    }
  }
  return lines;
}

function sessionIdFromDir(name: string): string {
  return name.startsWith('session-') ? name.slice('session-'.length) : name;
}

function textOf(content: unknown): string {
  if (!Array.isArray(content)) {
    return '';
  }
  return content
    .map((part) =>
      typeof part === 'object' && part !== null && typeof (part as { text?: unknown }).text === 'string'
        ? (part as { text: string }).text
        : ''
    )
    .filter((text) => text !== '')
    .join('\n');
}

function meaningfulUserText(text: string): string {
  if (text.startsWith('<system-reminder>')) {
    return '';
  }
  return text.trim();
}

/** Read-only хранилище сессий с кэшем по mtime/size. */
export class SessionStore {
  readonly #root: string;
  readonly #readFile: (filePath: string) => Promise<Buffer>;
  readonly #readdir: (directory: string) => Promise<readonly string[]>;
  readonly #stat: (filePath: string) => Promise<{ mtimeMs: number; size: number }>;
  readonly #cache = new Map<string, CacheEntry>();

  constructor(options: SessionStoreOptions = {}) {
    this.#root = options.root ?? path.join(os.homedir(), '.dsh', 'sessions');
    this.#readFile = options.readFile ?? ((filePath) => readFile(filePath));
    this.#readdir = options.readdir ?? ((directory) => readdir(directory));
    this.#stat =
      options.stat ?? ((filePath) => stat(filePath).then((stats) => ({ mtimeMs: stats.mtimeMs, size: stats.size })));
  }

  get root(): string {
    return this.#root;
  }

  /** Список сессий воркспейса; битые логи попадают в warnings. */
  async list(workspacePath: string): Promise<StoreScanResult> {
    const directory = path.join(this.#root, encodeWorkspacePath(workspacePath));
    let entries: readonly string[];
    try {
      entries = await this.#readdir(directory);
    } catch {
      return { sessions: [], warnings: [] };
    }
    const sessions: StoredSession[] = [];
    const warnings: string[] = [];
    for (const entry of entries) {
      const sessionPath = path.join(directory, entry);
      const filePath = path.join(sessionPath, 'session.v4.jsonl.zstd');
      let stats;
      try {
        stats = await this.#stat(filePath);
      } catch {
        continue;
      }
      const cached = this.#cache.get(filePath);
      if (cached !== undefined && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
        sessions.push(cached.session);
        continue;
      }
      try {
        const buffer = await this.#readFile(filePath);
        const lines = decompressFrames(buffer);
        const parsed = this.#parse(lines, entry, workspacePath, filePath, stats.mtimeMs);
        if (parsed === null) {
          warnings.push(`${filePath}: не удалось разобрать сессию`);
          continue;
        }
        this.#cache.set(filePath, {
          mtimeMs: stats.mtimeMs,
          size: stats.size,
          session: parsed.session,
          transcript: parsed.transcript
        });
        sessions.push(parsed.session);
      } catch (error) {
        warnings.push(`${filePath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { sessions, warnings };
  }

  /** История сессии (read-only); null — лог не найден/битый. */
  async transcript(workspacePath: string, sessionId: string): Promise<StoredSessionTranscript | null> {
    const directory = path.join(this.#root, encodeWorkspacePath(workspacePath));
    const filePath = path.join(directory, `session-${sessionId}`, 'session.v4.jsonl.zstd');
    try {
      const stats = await this.#stat(filePath);
      const cached = this.#cache.get(filePath);
      if (cached !== undefined && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
        return cached.transcript;
      }
      const lines = decompressFrames(await this.#readFile(filePath));
      const parsed = this.#parse(lines, `session-${sessionId}`, workspacePath, filePath, stats.mtimeMs);
      return parsed?.transcript ?? null;
    } catch {
      return null;
    }
  }

  #parse(
    lines: readonly string[],
    directoryName: string,
    workspacePath: string,
    filePath: string,
    mtimeMs: number
  ): { session: StoredSession; transcript: StoredSessionTranscript } | null {
    let sessionFrame: Record<string, unknown> | null = null;
    let preset: string | undefined;
    const messages: StoredSessionMessage[] = [];
    let title = '';
    let updatedAt = mtimeMs;

    for (const line of lines) {
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const type = frame['type'];
      const data = (frame['data'] ?? {}) as Record<string, unknown>;
      if (type === 'session') {
        sessionFrame = frame;
      } else if (type === 'agent-preset/selected') {
        preset = typeof data['agentPreset'] === 'string' ? data['agentPreset'] : preset;
      } else if (type === 'user/message' || type === 'assistant/message') {
        const content = data['content'];
        const text = textOf(content);
        if (text !== '') {
          messages.push({
            role: type === 'user/message' ? 'user' : 'assistant',
            text
          });
          if (title === '' && type === 'user/message') {
            const candidate = meaningfulUserText(text);
            if (candidate !== '') {
              title = candidate.slice(0, 120);
            }
          }
        }
      } else if (type === 'agent/inbox/spliced' && title === '') {
        const inserted = data['inserted'];
        if (Array.isArray(inserted)) {
          for (const item of inserted) {
            if (typeof item !== 'object' || item === null) {
              continue;
            }
            const record = item as Record<string, unknown>;
            if (record['role'] === 'user') {
              title = meaningfulUserText(textOf(record['content'])).slice(0, 120);
              if (title !== '') {
                break;
              }
            }
          }
        }
      }
      if (typeof frame['time'] === 'number') {
        updatedAt = Math.max(updatedAt, frame['time']);
      }
    }

    if (sessionFrame === null) {
      return null;
    }
    const cwd = typeof sessionFrame['cwd'] === 'string' ? sessionFrame['cwd'] : '';
    if (cwd !== '' && path.resolve(cwd) !== path.resolve(workspacePath)) {
      return null;
    }
    const id =
      typeof sessionFrame['id'] === 'string'
        ? sessionFrame['id'].replace(/^session-/, '')
        : sessionIdFromDir(directoryName);
    const createdAtMs = typeof sessionFrame['createdAt'] === 'number' ? sessionFrame['createdAt'] : mtimeMs;
    const summary: DshSessionSummary = {
      id,
      workspaceId: createHash('sha256').update(path.resolve(workspacePath)).digest('hex').slice(0, 16),
      ...(title === '' ? {} : { title }),
      status: 'paused',
      ...(typeof sessionFrame['model'] === 'string' ? { model: sessionFrame['model'] } : {}),
      preset:
        preset ??
        (typeof sessionFrame['agentPreset'] === 'string'
          ? sessionFrame['agentPreset']
          : 'standard'),
      updatedAt: new Date(updatedAt).toISOString()
    };
    return {
      session: {
        summary,
        createdAt: new Date(createdAtMs).toISOString(),
        path: filePath,
        messageCount: messages.length
      },
      transcript: { id, messages }
    };
  }
}
