/**
 * Самодостаточный рантайм VSIX (#028): скачивание pinned-@deepseek-ai/dsh в
 * globalStorage расширения. Никаких установок в системные каталоги; только
 * явное согласие пользователя (UI в extension.ts) и проверка SHA-512.
 *
 * Архив — npm-pack tarball (`package/...`) или архив с корнем рантайма;
 * после распаковки обязательны `lib/bin.js` и package.json с pinned-версией.
 * Модуль без `vscode`: сеть/распаковка — порты, тесты на моках.
 */

import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { Transform, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

/** Версия рантайма, совместимая с ACP-адаптером (#021/#028). */
export const PINNED_DSH_VERSION = '0.2.2-rc.1';
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 120_000;
export const BUNDLED_RUNTIME_ROOT = 'runtime';

export interface RuntimeBundlePorts {
  readonly globalStorageDirectory: string;
  /** URL архива рантайма (release asset/npm tarball). */
  readonly downloadUrl: string;
  /** SHA-512 в формате npm integrity: `sha512-<base64>`. Обязателен. */
  readonly checksum: string;
  readonly version?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: ((url: string, init: { signal: AbortSignal }) => Promise<{
    ok: boolean;
    status: number;
    body?: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | null | undefined;
    headers?: { get(name: string): string | null } | undefined;
    arrayBuffer?: (() => Promise<ArrayBuffer>) | undefined;
  }>) | undefined;
  /** Распаковка архива в пустой каталог. */
  readonly extract?: ((archivePath: string, destination: string) => Promise<void>) | undefined;
  /** Подмена write-stream (тесты ошибок записи). */
  readonly createWriteStream?: ((filePath: string) => Writable) | undefined;
  readonly onProgress?: ((message: string) => void) | undefined;
  readonly readFile?: ((filePath: string) => Promise<string>) | undefined;
}

export interface RuntimeBundleResult {
  readonly ok: boolean;
  readonly version: string;
  /** Каталог рантайма (содержит lib/bin.js). */
  readonly runtimeDir: string;
  /** Точка запуска для discovery (`runtime/lib/bin.js`). */
  readonly command: string;
  readonly error?: string | undefined;
  readonly reused?: boolean | undefined;
}

/** Каталог bundled-рантайма внутри globalStorage. */
export function bundledRuntimeDirectory(globalStorageDirectory: string): string {
  return path.join(globalStorageDirectory, BUNDLED_RUNTIME_ROOT);
}

/** Команда запуска bundled-рантайма (env-node скрипт, AcpRuntime умеет node). */
export function bundledRuntimeCommand(globalStorageDirectory: string): string {
  return path.join(bundledRuntimeDirectory(globalStorageDirectory), 'lib', 'bin.js');
}

/** Проверка SHA-512 buffers против npm integrity. */
export function verifyChecksum(buffer: Buffer, integrity: string): boolean {
  const match = /^sha512-([A-Za-z0-9+/=]+)$/.exec(integrity.trim());
  if (match === null) {
    return false;
  }
  const digest = createHash('sha512').update(buffer).digest('base64');
  return digest === match[1];
}

/** Уже установленный рантайм нужной версии (без сети). */
export async function installedRuntime(
  ports: Pick<RuntimeBundlePorts, 'globalStorageDirectory' | 'version' | 'readFile'>
): Promise<{ runtimeDir: string; command: string; version: string } | undefined> {
  const version = ports.version ?? PINNED_DSH_VERSION;
  const runtimeDir = bundledRuntimeDirectory(ports.globalStorageDirectory);
  const read = ports.readFile ?? ((filePath: string) => readFile(filePath, 'utf8'));
  try {
    const meta = JSON.parse(await read(path.join(runtimeDir, 'version.json'))) as {
      version?: unknown;
    };
    if (meta.version !== version) {
      return undefined;
    }
    await stat(path.join(runtimeDir, 'lib', 'bin.js'));
    return { runtimeDir, command: path.join(runtimeDir, 'lib', 'bin.js'), version };
  } catch {
    return undefined;
  }
}

/** Распаковка tar.gz через системный tar (есть в macOS/Linux/Windows 10+). */
async function extractTarGz(archivePath: string, destination: string): Promise<void> {
  const run = promisify(execFile);
  try {
    await run('tar', ['-xzf', archivePath, '-C', destination, '--strip-components=1'], {
      timeout: DEFAULT_DOWNLOAD_TIMEOUT_MS
    });
    await stat(path.join(destination, 'lib', 'bin.js'));
  } catch {
    // архив с корнем рантайма без package/ — пробуем без strip
    await rm(destination, { recursive: true, force: true });
    await mkdir(destination, { recursive: true });
    await run('tar', ['-xzf', archivePath, '-C', destination], {
      timeout: DEFAULT_DOWNLOAD_TIMEOUT_MS
    });
    await stat(path.join(destination, 'lib', 'bin.js'));
  }
}

/**
 * Скачивает и распаковывает рантайм в globalStorage. Существующий рантайм той
 * же версии переиспользуется. При любой ошибке staging удаляется.
 */
export async function installBundledRuntime(
  ports: RuntimeBundlePorts
): Promise<RuntimeBundleResult> {
  const version = ports.version ?? PINNED_DSH_VERSION;
  const runtimeDir = bundledRuntimeDirectory(ports.globalStorageDirectory);
  const command = path.join(runtimeDir, 'lib', 'bin.js');
  const existing = await installedRuntime(ports);
  if (existing !== undefined) {
    ports.onProgress?.(`рантайм ${version} уже установлен: ${existing.runtimeDir}`);
    return { ok: true, version, runtimeDir, command, reused: true };
  }

  const url = ports.downloadUrl.trim();
  if (!/^https?:\/\//i.test(url)) {
    return {
      ok: false,
      version,
      runtimeDir,
      command,
      error: 'не задан URL архива рантайма (dsh.runtime.downloadUrl)'
    };
  }
  if (!/^sha512-[A-Za-z0-9+/=]+$/.test(ports.checksum.trim())) {
    return {
      ok: false,
      version,
      runtimeDir,
      command,
      error: 'не задана SHA-512 контрольная сумма рантайма (dsh.runtime.checksum)'
    };
  }

  const timeoutMs = ports.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const controller = new AbortController();
  let idleTimer = setTimeout(() => controller.abort(), timeoutMs);
  idleTimer.unref?.();
  const resetIdle = (): void => {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(), timeoutMs);
    idleTimer.unref?.();
  };
  const staging = `${runtimeDir}.staging-${String(process.pid)}-${String(Date.now())}`;
  const archive = path.join(staging, 'runtime.tar.gz');
  try {
    await mkdir(ports.globalStorageDirectory, { recursive: true });
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    ports.onProgress?.(`скачивание рантайма ${version}: ${url}`);
    const fetchImpl = ports.fetch ?? ((input, init) => fetch(input, init));
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) {
      throw new Error(`HTTP ${String(response.status)} при скачивании рантайма`);
    }
    const hash = createHash('sha512');
    let received = 0;
    const total = Number(response.headers?.get('content-length') ?? 0);
    const body = response.body;
    const streamed =
      body !== undefined &&
      body !== null &&
      typeof (body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] === 'function';
    if (streamed) {
      const output = (ports.createWriteStream ?? ((filePath: string) => createWriteStream(filePath, { flags: 'w' })))(archive);
      let lastReport = 0;
      const hasher = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          const buffer = Buffer.from(chunk);
          received += buffer.length;
          hash.update(buffer);
          resetIdle();
          if (received - lastReport >= 10 * 1024 * 1024) {
            lastReport = received;
            ports.onProgress?.(
              total > 0
                ? `скачано ${String(received)} из ${String(total)} байт`
                : `скачано ${String(received)} байт`
            );
          }
          callback(null, buffer);
        }
      });
      // pipeline уничтожает поток и отклоняет промис при ENOSPC/EACCES —
      // необработанного 'error' нет, staging удалит внешний catch.
      await pipeline(body as AsyncIterable<Uint8Array>, hasher, output);
    } else {
      if (response.arrayBuffer === undefined) {
        throw new Error('сервер не отдал тело архива');
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      received = buffer.length;
      hash.update(buffer);
      await writeFile(archive, buffer);
    }
    resetIdle();
    const checksum = `sha512-${hash.digest('base64')}`;
    ports.onProgress?.(`проверка SHA-512 (${String(received)} байт)`);
    if (checksum !== ports.checksum.trim()) {
      throw new Error('контрольная сумма рантайма не совпала — архив повреждён или подменён');
    }
    ports.onProgress?.('распаковка рантайма');
    await (ports.extract ?? extractTarGz)(archive, staging);
    const manifestRaw = await (ports.readFile ?? ((filePath: string) => readFile(filePath, 'utf8')))(
      path.join(staging, 'package.json')
    );
    const manifest = JSON.parse(manifestRaw) as { name?: unknown; version?: unknown };
    if (manifest.name !== '@deepseek-ai/dsh') {
      throw new Error(`архив не @deepseek-ai/dsh (name=${String(manifest.name)})`);
    }
    if (manifest.version !== version) {
      throw new Error(
        `версия архива ${String(manifest.version)} не совпадает с ожидаемой ${version}`
      );
    }
    await stat(path.join(staging, 'lib', 'bin.js'));
    await rm(path.join(staging, 'runtime.tar.gz'), { force: true });
    await writeFile(
      path.join(staging, 'version.json'),
      JSON.stringify({ version, checksum: ports.checksum, installedAt: new Date().toISOString() })
    );
    // Атомарная подмена: старый рантайм уводим в backup, при сбое rename
    // возвращаем его на место; удаляем backup только после успеха.
    const backup = `${runtimeDir}.old-${String(process.pid)}-${String(Date.now())}`;
    let movedOld = false;
    try {
      await rename(runtimeDir, backup);
      movedOld = true;
    } catch {
      // рантайма ещё не было
    }
    try {
      await rename(staging, runtimeDir);
    } catch (error) {
      if (movedOld) {
        await rename(backup, runtimeDir).catch(() => undefined);
      }
      throw error;
    }
    if (movedOld) {
      await rm(backup, { recursive: true, force: true });
    }
    ports.onProgress?.(`рантайм ${version} установлен: ${runtimeDir}`);
    return { ok: true, version, runtimeDir, command };
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(() => undefined);
    return {
      ok: false,
      version,
      runtimeDir,
      command,
      error: error instanceof Error ? error.message : String(error)
    };
  } finally {
    clearTimeout(idleTimer);
  }
}
