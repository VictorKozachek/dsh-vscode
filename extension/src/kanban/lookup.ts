/** Выбор файла карточки среди копий main/worktree и multi-root (#037). */

import path from 'node:path';

export interface CardFileSelection {
  /** Файл карточки, который нужно править. */
  readonly filePath: string;
  /** Корень карточки (worktree или репозиторий) — для task-move/new. */
  readonly cardRoot: string;
  /** Workspace-корень, которому принадлежит карточка (для owner/merge). */
  readonly workspaceRoot: string;
}

export function cardRootOf(filePath: string): string | null {
  const marker = `${path.sep}.kanban${path.sep}`;
  const index = filePath.indexOf(marker);
  return index === -1 ? null : filePath.slice(0, index);
}

/**
 * Из копий одной карточки выбирает одну.
 *
 * - Копии внутри одного workspace-корня (main + worktrees/007) — не multi-root:
 *   предпочитаем worktree-копию (активная задача живёт там).
 * - Карточки с одинаковым id в разных workspace-корнях (A/B) — неоднозначно,
 *   возвращаем null.
 */
export function selectCardFile(
  files: readonly string[],
  workspaceRoots: readonly string[]
): CardFileSelection | null {
  const groups = new Map<string, string[]>();
  for (const filePath of files) {
    const workspaceRoot = workspaceRoots
      .filter((root) => filePath.startsWith(`${root.replace(/\/+$/, '')}/`))
      .sort((a, b) => b.length - a.length)[0];
    if (workspaceRoot === undefined) {
      continue;
    }
    const list = groups.get(workspaceRoot) ?? [];
    list.push(filePath);
    groups.set(workspaceRoot, list);
  }
  if (groups.size !== 1) {
    return null;
  }
  const [workspaceRoot, list] = [...groups.entries()][0] ?? [];
  if (workspaceRoot === undefined || list === undefined || list.length === 0) {
    return null;
  }
  const filePath =
    list.find((candidate) => candidate.includes(`${path.sep}worktrees${path.sep}`)) ??
    list[0];
  if (filePath === undefined) {
    return null;
  }
  const cardRoot = cardRootOf(filePath);
  if (cardRoot === null) {
    return null;
  }
  return { filePath, cardRoot, workspaceRoot };
}
