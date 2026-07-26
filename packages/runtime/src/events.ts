import { createId, type EventHandler, type EventRecord } from "@patience/core";
import type { StorageAdapter } from "@patience/core";

export class EventBus {
  private readonly handlers = new Map<string, Set<EventHandler>>();
  private readonly waiters = new Map<
    string,
    Set<{
      correlationId?: string;
      resolve: (payload: unknown) => void;
    }>
  >();

  constructor(private readonly storage: StorageAdapter) {}

  on(type: string, handler: EventHandler): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler);
    return () => set.delete(handler);
  }

  async emit(input: {
    type: string;
    runId: string;
    taskId?: string | null;
    payload?: unknown;
    traceId?: string | null;
    parentSpanId?: string | null;
  }): Promise<EventRecord> {
    const event = await this.storage.appendEvent({
      id: createId("evt"),
      type: input.type,
      timestamp: new Date().toISOString(),
      runId: input.runId,
      taskId: input.taskId ?? null,
      payload: input.payload ?? null,
      traceId: input.traceId ?? null,
      parentSpanId: input.parentSpanId ?? null,
    });

    const handlers = [
      ...(this.handlers.get(input.type) ?? []),
      ...(this.handlers.get("*") ?? []),
    ];
    await Promise.all(handlers.map((handler) => handler(event)));

    // Application-level events (e.g. report.approved) wake waiters.
    this.notifyWaiters(input.type, input.payload);

    return event;
  }

  async *stream(runId: string, options?: { pollMs?: number }): AsyncGenerator<EventRecord> {
    const pollMs = options?.pollMs ?? 50;
    let index = 0;
    while (true) {
      const events = await this.storage.listEvents(runId);
      while (index < events.length) {
        const event = events[index++];
        if (event) yield event;
      }
      const run = await this.storage.getRun(runId);
      if (
        run &&
        (run.status === "completed" ||
          run.status === "failed" ||
          run.status === "cancelled")
      ) {
        const final = await this.storage.listEvents(runId);
        while (index < final.length) {
          const event = final[index++];
          if (event) yield event;
        }
        return;
      }
      await sleep(pollMs);
    }
  }

  waitForEvent(event: string, correlationId?: string): Promise<unknown> {
    return new Promise((resolve) => {
      let set = this.waiters.get(event);
      if (!set) {
        set = new Set();
        this.waiters.set(event, set);
      }
      set.add({ correlationId, resolve });
    });
  }

  publish(event: string, payload: { correlationId?: string; data?: unknown }): void {
    this.notifyWaiters(event, payload);
  }

  private notifyWaiters(event: string, payload: unknown): void {
    const set = this.waiters.get(event);
    if (!set || set.size === 0) return;

    const correlationId =
      payload &&
      typeof payload === "object" &&
      payload !== null &&
      "correlationId" in payload
        ? String((payload as { correlationId?: unknown }).correlationId ?? "")
        : undefined;

    for (const waiter of [...set]) {
      if (
        waiter.correlationId &&
        correlationId &&
        waiter.correlationId !== correlationId
      ) {
        continue;
      }
      set.delete(waiter);
      const data =
        payload &&
        typeof payload === "object" &&
        payload !== null &&
        "data" in payload
          ? (payload as { data: unknown }).data
          : payload;
      waiter.resolve(data);
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
