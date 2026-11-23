/** Настройка `dsh.chat.editorOpen` (#032), без зависимости от vscode. */

export type ChatEditorOpenMode = 'onSessionSelect' | 'always' | 'manual';

/** Открывать ли панель для события. New Session открывается всегда. */
export function shouldOpenEditorPanel(
  mode: ChatEditorOpenMode,
  reason: 'sessionSelect' | 'newSession' | 'activate'
): boolean {
  if (reason === 'newSession') {
    return true;
  }
  if (mode === 'manual') {
    return false;
  }
  if (mode === 'always') {
    return true;
  }
  return reason === 'sessionSelect';
}

export function parseChatEditorOpenMode(value: unknown): ChatEditorOpenMode {
  return value === 'always' || value === 'manual' || value === 'onSessionSelect'
    ? value
    : 'onSessionSelect';
}
