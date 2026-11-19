/**
 * Доставка наряда в сессию, которая живёт в другом DSH-процессе (#037):
 * временный ACP-рантайм делает `session/resume` + `session/prompt` и
 * останавливается. Это не требует плагина и работает через общее хранилище.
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
