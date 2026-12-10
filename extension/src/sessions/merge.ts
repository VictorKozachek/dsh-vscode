/**
 * Слияние ACP-сессий и исторических сессий хранилища (#025): без дублей по id,
 * активная помечена, ACP-метаданные приоритетнее для активной.
 */

import type { DshSessionSummary } from '@dsh-vscode/protocol';

export function normalizeSessionId(id: string): string {
  return id.replace(/^session-/, '');
}

/** ACP-сессии + сессии хранилища; дубликаты по id, активная — active. */
export function mergeSessionSources(
  acpSessions: readonly DshSessionSummary[],
  storedSessions: readonly DshSessionSummary[],
  activeSessionId: string | null
): DshSessionSummary[] {
  const merged = new Map<string, DshSessionSummary>();
  for (const session of [...acpSessions, ...storedSessions]) {
    const id = normalizeSessionId(session.id);
    if (id === '') {
      continue;
    }
    const existing = merged.get(id);
    const candidate: DshSessionSummary = {
      ...session,
      id,
      ...(activeSessionId !== null && normalizeSessionId(activeSessionId) === id
        ? { status: 'active' as const }
        : {})
    };
    if (existing === undefined) {
      merged.set(id, candidate);
      continue;
    }
    // ACP-запись приоритетнее (свежий title/status), хранилище дополняет
    // model/preset, если у ACP их нет.
    merged.set(id, {
      ...candidate,
      ...existing,
      // lock — из хранилища: ACP-запись о нём не знает, но запись запрещена.
      ...(candidate.locked === true ? { locked: true } : {}),
      ...(existing.model === undefined && candidate.model !== undefined
        ? { model: candidate.model }
        : {}),
      ...(existing.preset === undefined && candidate.preset !== undefined
        ? { preset: candidate.preset }
        : {})
    });
  }
  return [...merged.values()].sort((left, right) =>
    right.updatedAt.localeCompare(left.updatedAt)
  );
}
