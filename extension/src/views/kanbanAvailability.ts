/** Доступна ли Board-вкладка: включён kanban и есть `.kanban/tasks` (#032). */

export interface KanbanAvailabilityPorts {
  readonly enabled: boolean;
  readonly tasksDirectoryExists: () => Promise<boolean> | boolean;
}

export async function isKanbanBoardAvailable(ports: KanbanAvailabilityPorts): Promise<boolean> {
  if (!ports.enabled) {
    return false;
  }
  try {
    return await ports.tasksDirectoryExists();
  } catch {
    return false;
  }
}
