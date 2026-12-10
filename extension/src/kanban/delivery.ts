/**
 * Офлайн-продолжение сессии через общее хранилище (#037).
 *
 * Временный ACP-рантайм делает `session/resume` + `session/prompt` и
 * останавливается. Это НЕ доставка наряда в живую сессию роли: UI/агент
 * владельца в другом процессе уведомление не увидит, а живая сессия обычно
 * держит `session.lock`. Живой канал — только `sessionController.prompt`
 * штатного плагина (перенесено в #034); здесь — честный offline-fallback.
 */

export interface DeliveryRuntime {
  start(): Promise<void>;
  resumeSession(sessionId: string): Promise<unknown>;
  promptSession(sessionId: string, text: string): Promise<unknown>;
  stop(): Promise<void>;
}

export interface DeliveryResult {
  readonly ok: boolean;
  readonly error?: string | undefined;
}

/** Доставить один наряд; рантайм всегда останавливается. */
export async function deliverToSession(
  createRuntime: () => DeliveryRuntime,
  sessionId: string,
  text: string
): Promise<DeliveryResult> {
  const runtime = createRuntime();
  try {
    await runtime.start();
    await runtime.resumeSession(sessionId);
    await runtime.promptSession(sessionId, text);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    try {
      await runtime.stop();
    } catch {
      // остановка не должна маскировать результат доставки
    }
  }
}
