/** Выбор файла карточки среди копий main/worktree и multi-root (#037). */

import path from 'node:path';

export interface CardFileSelection {
  readonly filePath: string;
  readonly cardRoot: string;
  readonly workspaceRoot: string;
}

export function cardRootOf(filePath: string): string | null {
  const marker = `${path.sep}.kanban${path.sep}`;
  const index = filePath.indexOf(marker);
  if (index !== -1) {
    return filePath.slice(0, index);
  }
  const normalized = filePath.replace(/\\/g, '/');
  const posixIndex = normalized.indexOf('/.kanban/');
  if (posixIndex === -1) {
    return null;
  }
  return filePath.slice(0, posixIndex).replace(/\//g, path.sep);
}

const normalize = (value: string): string => value.replace(/\\/g, '/').replace(/\/+$/, '');

/** Относительный путь внутри workspace-корня (posix-разделители) или null. */
function relativeWithin(root: string, filePath: string): string | null {
  const normalizedRoot = normalize(root);
  const normalizedFile = normalize(filePath);
  if (normalizedFile === normalizedRoot) {
    return '';
  }
  const prefix = `${normalizedRoot}/`;
  return normalizedFile.startsWith(prefix) ? normalizedFile.slice(prefix.length) : null;
}

/**
 * Из копий одной карточки выбирает одну.
 *
 * - Своя worktree-копия `<root>/worktrees/<id>/.kanban/tasks/<id>.md` важнее
 *   main-копии; унаследованные копии в чужих worktrees игнорируются.
 * - Если своей worktree-копии нет — `<root>/.kanban/tasks/<id>.md`.
 * - Одинаковый id в разных workspace-корнях (A/B) — null.
 */
export function selectCardFile(
  files: readonly string[],
  workspaceRoots: readonly string[],
  cardId: string
): CardFileSelection | null {
  const groups = new Map<string, string[]>();
  for (const filePath of files) {
    const workspaceRoot = [...workspaceRoots]
      .filter((root) => relativeWithin(root, filePath) !== null)
      .sort((a, b) => normalize(b).length - normalize(a).length)[0];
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
  const ownWorktree = list.find(
    (file) => relativeWithin(workspaceRoot, file) === `worktrees/${cardId}/.kanban/tasks/${cardId}.md`
  );
  const mainCopy = list.find(
    (file) => relativeWithin(workspaceRoot, file) === `.kanban/tasks/${cardId}.md`
  );
  const filePath = ownWorktree ?? mainCopy ?? list[0];
  if (filePath === undefined) {
    return null;
  }
  const cardRoot = cardRootOf(filePath);
  if (cardRoot === null) {
    return null;
  }
  return { filePath, cardRoot, workspaceRoot };
}
