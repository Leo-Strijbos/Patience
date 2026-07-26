import type {
  GenerateObjectOptions,
  GenerateTextOptions,
  ModelClient,
  RunToolsOptions,
  StreamTextOptions,
} from "@patience/core";

export type FakeModelResponse =
  | { kind: "text"; text: string }
  | { kind: "object"; object: unknown }
  | { kind: "error"; error: Error };

/**
 * Queue scripted model responses for deterministic tests.
 * Keys may be task-type hints used by test helpers, or "*" as default.
 */
export class FakeModelClient implements ModelClient {
  private readonly queues = new Map<string, FakeModelResponse[]>();
  private readonly defaultQueue: FakeModelResponse[] = [];
  readonly calls: Array<{ method: string; prompt: string }> = [];

  enqueueText(text: string, key = "*"): this {
    this.push(key, { kind: "text", text });
    return this;
  }

  enqueueObject(object: unknown, key = "*"): this {
    this.push(key, { kind: "object", object });
    return this;
  }

  enqueueError(error: Error, key = "*"): this {
    this.push(key, { kind: "error", error });
    return this;
  }

  withModelResponse(_key: string, response: unknown): this {
    // Key is kept for API readability (e.g. "plan"); responses are consumed FIFO.
    if (typeof response === "string") return this.enqueueText(response);
    return this.enqueueObject(response);
  }

  async generateText(options: GenerateTextOptions) {
    this.calls.push({ method: "generateText", prompt: options.prompt });
    const next = this.takeNext("*");
    if (next.kind === "error") throw next.error;
    if (next.kind === "text") return { text: next.text, usage: { fake: true } };
    return { text: JSON.stringify(next.object), usage: { fake: true } };
  }

  async generateObject<T = unknown>(options: GenerateObjectOptions<T>) {
    this.calls.push({ method: "generateObject", prompt: options.prompt });
    const next = this.takeNext("*");
    if (next.kind === "error") throw next.error;
    if (next.kind === "object") {
      return { object: next.object as T, usage: { fake: true } };
    }
    return { object: JSON.parse(next.text) as T, usage: { fake: true } };
  }

  async *streamText(options: StreamTextOptions) {
    const { text } = await this.generateText(options);
    yield { textDelta: text };
  }

  async runTools(options: RunToolsOptions) {
    const { text } = await this.generateText({
      prompt: options.prompt,
      system: options.system,
      signal: options.signal,
    });
    return { text, toolCalls: [] };
  }

  private push(key: string, response: FakeModelResponse): void {
    if (key === "*") {
      this.defaultQueue.push(response);
      return;
    }
    const queue = this.queues.get(key) ?? [];
    queue.push(response);
    this.queues.set(key, queue);
  }

  private takeNext(key: string): FakeModelResponse {
    const keyed = this.queues.get(key);
    if (keyed && keyed.length > 0) return keyed.shift()!;
    if (this.defaultQueue.length > 0) return this.defaultQueue.shift()!;
    throw new Error("FakeModelClient: no scripted responses remaining");
  }
}
