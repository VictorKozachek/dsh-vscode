/** Тонкая обёртка статус-бара синхронизации (#030) без `vscode` в тестах. */
import type { WorkspaceSyncSnapshot } from './sync';
import { syncStatusText } from './sync';

export interface SyncStatusItemPort {
  text: string;
  tooltip: unknown;
  command: unknown;
  show(): void;
}

/** Обновляет отдельный индикатор `DSH · synced with app` + tooltip. */
export function applySyncStatus(
  item: SyncStatusItemPort | undefined,
  snapshot: WorkspaceSyncSnapshot,
  diagnosticsCommand: string
): void {
  if (item === undefined) {
    return;
  }
  item.text = syncStatusText(snapshot.state);
  item.tooltip = `${snapshot.appInstalled ? 'Приложение DSH найдено' : 'Приложение DSH не найдено'}\n` +
    `Рантайм: ${snapshot.runtimeSource ?? 'нет'}\n` +
    `Версия: ${snapshot.runtimeVersion ?? 'неизвестна'}\n` +
    `Хранилище: ${snapshot.storagePath}`;
  item.command = diagnosticsCommand;
  item.show();
}
