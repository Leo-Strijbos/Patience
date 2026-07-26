/**
 * Provider-neutral model client surface.
 * Phase 1 includes a stub; OpenAI/Anthropic adapters arrive in Phase 3.
 */
export interface GenerateTextOptions {
  prompt: string;
  system?: string;
  signal?: AbortSignal;
  [key: string]: unknown;
}

export interface GenerateObjectOptions<T = unknown> {
  prompt: string;
  schema: unknown;
  system?: string;
  signal?: AbortSignal;
  [key: string]: unknown;
}

export interface StreamTextOptions {
  prompt: string;
  system?: string;
  signal?: AbortSignal;
  [key: string]: unknown;
}

export interface RunToolsOptions {
  prompt: string;
  tools: unknown[];
  system?: string;
  signal?: AbortSignal;
  [key: string]: unknown;
}

export interface ModelClient {
  generateText(options: GenerateTextOptions): Promise<{ text: string; usage?: unknown }>;
  generateObject<T = unknown>(
    options: GenerateObjectOptions<T>,
  ): Promise<{ object: T; usage?: unknown }>;
  streamText(
    options: StreamTextOptions,
  ): AsyncIterable<{ textDelta: string }>;
  runTools(options: RunToolsOptions): Promise<{ text: string; toolCalls: unknown[] }>;
}

export class UnconfiguredModelClient implements ModelClient {
  private fail(): never {
    throw new Error(
      "No model client configured. Pass `model` to createAgent() or use ctx.model only after configuring a provider adapter.",
    );
  }

  async generateText(): Promise<{ text: string }> {
    this.fail();
  }

  async generateObject<T = unknown>(): Promise<{ object: T }> {
    this.fail();
  }

  async *streamText(): AsyncIterable<{ textDelta: string }> {
    this.fail();
  }

  async runTools(): Promise<{ text: string; toolCalls: unknown[] }> {
    this.fail();
  }
}
