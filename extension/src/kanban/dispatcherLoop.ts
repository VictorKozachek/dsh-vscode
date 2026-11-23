/** Последовательный запуск диспетчера: события во время доставки не теряются. */

export interface DispatcherLoop {
  request(): Promise<void>;
  readonly running: boolean;
}

export function createDispatcherLoop(run: () => Promise<void>): DispatcherLoop {
  let running = false;
  let pending = false;
  return {
    get running() {
      return running;
    },
    async request() {
      if (running) {
        pending = true;
        return;
      }
      running = true;
      try {
        do {
          pending = false;
          await run();
        } while (pending);
      } finally {
        running = false;
      }
    }
  };
}
