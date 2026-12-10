import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

register('./helpers/ts-loader.mjs', import.meta.url);
const {
  bundledRuntimeCommand,
  installBundledRuntime,
  PINNED_DSH_VERSION,
  verifyChecksum
} = await import('../extension/src/runtime/bundle.ts');
const { discoverRuntime } = await import('../extension/src/runtime/discovery.ts');

function integrity(buffer) {
  return `sha512-${createHash('sha512').update(buffer).digest('base64')}`;
}

function archive() {
  return Buffer.from('fake-runtime-archive');
}

async function extractTo(destination) {
  await mkdir(path.join(destination, 'lib'), { recursive: true });
  await writeFile(path.join(destination, 'lib', 'bin.js'), '#!/usr/bin/env node\n');
  await writeFile(
    path.join(destination, 'package.json'),
    JSON.stringify({ name: '@deepseek-ai/dsh', version: PINNED_DSH_VERSION })
  );
}

async function harness(overrides = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-runtime-'));
  const buffer = archive();
  const calls = { fetch: 0, extract: 0 };
  const ports = {
    globalStorageDirectory: root,
    downloadUrl: 'https://example.test/dsh-runtime.tar.gz',
    checksum: integrity(buffer),
    extract: async (_archivePath, destination) => {
      calls.extract += 1;
      await extractTo(destination);
    },
    fetch: async () => {
      calls.fetch += 1;
      return {
        ok: true,
        status: 200,
        async arrayBuffer() {
          return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
        }
      };
    },
    ...overrides
  };
  return { root, ports, calls };
}

test('#028: checksum проверяется по SHA-512', () => {
  const buffer = archive();
  assert.equal(verifyChecksum(buffer, integrity(buffer)), true);
  assert.equal(verifyChecksum(Buffer.from('other'), integrity(buffer)), false);
  assert.equal(verifyChecksum(buffer, 'sha256-abc'), false);
  assert.equal(verifyChecksum(buffer, 'мусор'), false);
});

test('#028: скачивание и распаковка в globalStorage, повтор без сети', async () => {
  const { root, ports, calls } = await harness();
  try {
    const first = await installBundledRuntime(ports);
    assert.equal(first.ok, true, first.error);
    assert.equal(first.version, PINNED_DSH_VERSION);
    assert.equal(calls.fetch, 1);
    assert.equal(calls.extract, 1);
    assert.equal(first.command, bundledRuntimeCommand(root));
    await readFile(path.join(root, 'runtime', 'lib', 'bin.js'));
    const meta = JSON.parse(await readFile(path.join(root, 'runtime', 'version.json'), 'utf8'));
    assert.equal(meta.version, PINNED_DSH_VERSION);

    const second = await installBundledRuntime(ports);
    assert.equal(second.ok, true);
    assert.equal(second.reused, true);
    assert.equal(calls.fetch, 1, 'повтор не ходит в сеть');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#028: битый архив по checksum не устанавливается и не оставляет staging', async () => {
  const { root, ports } = await harness({ checksum: 'sha512-AAAA' });
  try {
    const result = await installBundledRuntime(ports);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /контрольная сумма/);
    await assert.rejects(readFile(path.join(root, 'runtime', 'lib', 'bin.js')));
    const entries = await import('node:fs/promises').then((fs) => fs.readdir(root));
    assert.deepEqual(entries.filter((entry) => entry.includes('staging')), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#028: несовместимая версия архива — понятная ошибка', async () => {
  const { root, ports } = await harness({
    extract: async (_archivePath, destination) => {
      await mkdir(path.join(destination, 'lib'), { recursive: true });
      await writeFile(path.join(destination, 'lib', 'bin.js'), '');
      await writeFile(
        path.join(destination, 'package.json'),
        JSON.stringify({ name: '@deepseek-ai/dsh', version: '0.0.1' })
      );
    }
  });
  try {
    const result = await installBundledRuntime(ports);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /не совпадает с ожидаемой/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#028: без URL/checksum установка не начинается', async () => {
  const { root, ports, calls } = await harness({ downloadUrl: '' });
  try {
    const result = await installBundledRuntime(ports);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /URL/);
    assert.equal(calls.fetch, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('#028: офлайн — ошибка установки, discovery остаётся missing (read-only сессии #025)', async () => {
  const { root, ports } = await harness({
    fetch: async () => {
      throw new Error('offline');
    }
  });
  try {
    const result = await installBundledRuntime(ports);
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /offline/);
    const discovery = await discoverRuntime({
      bundledPath: bundledRuntimeCommand(root),
      executablePath: '/missing/dsh',
      homeDirectory: root,
      isFile: async () => false,
      which: async () => null,
      allowNpxFallback: false
    });
    assert.equal(discovery.status, 'missing');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
