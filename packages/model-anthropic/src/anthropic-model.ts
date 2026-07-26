import Anthropic from "@anthropic-ai/sdk";
import {
  RetryableError,
  extractJsonObject,
  parseAgainstSchema,
  schemaToJsonSchema,
  type GenerateObjectOptions,
  type GenerateTextOptions,
  type ModelClient,
  type RunToolsOptions,
  type StreamTextOptions,
} from "@patience/core";

export interface AnthropicModelOptions {
  apiKey?: string;
  model?: string;
  maxTokens?: number;
  baseURL?: string;
}

export class AnthropicModelClient implements ModelClient {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly maxTokens: number;

  constructor(options: AnthropicModelOptions = {}) {
    this.client = new Anthropic({
      apiKey: options.apiKey ?? process.env.ANTHROPIC_API_KEY,
      baseURL: options.baseURL,
    });
    this.model = options.model ?? "claude-sonnet-4-20250514";
    this.maxTokens = options.maxTokens ?? 4096;
  }

  async generateText(options: GenerateTextOptions) {
    try {
      const started = Date.now();
      const response = await this.client.messages.create(
        {
          model: (options.model as string | undefined) ?? this.model,
          max_tokens: (options.maxTokens as number | undefined) ?? this.maxTokens,
          system: options.system,
          messages: [{ role: "user", content: options.prompt }],
        },
        { signal: options.signal },
      );
      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      return {
        text,
        usage: {
          ...response.usage,
          latencyMs: Date.now() - started,
          provider: "anthropic",
          model: response.model,
        },
      };
    } catch (error) {
      throw mapAnthropicError(error);
    }
  }

  async generateObject<T = unknown>(options: GenerateObjectOptions<T>) {
    try {
      const started = Date.now();
      const jsonSchema = schemaToJsonSchema(options.schema);
      const response = await this.client.messages.create(
        {
          model: (options.model as string | undefined) ?? this.model,
          max_tokens: (options.maxTokens as number | undefined) ?? this.maxTokens,
          system: options.system,
          messages: [
            {
              role: "user",
              content: `${options.prompt}\n\nReturn ONLY valid JSON matching this schema:\n${JSON.stringify(jsonSchema)}`,
            },
          ],
        },
        { signal: options.signal },
      );
      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      const raw = extractJsonObject(text);
      return {
        object: parseAgainstSchema<T>(options.schema, raw),
        usage: {
          ...response.usage,
          latencyMs: Date.now() - started,
          provider: "anthropic",
          model: response.model,
        },
      };
    } catch (error) {
      throw mapAnthropicError(error);
    }
  }

  async *streamText(options: StreamTextOptions) {
    try {
      const stream = this.client.messages.stream(
        {
          model: (options.model as string | undefined) ?? this.model,
          max_tokens: (options.maxTokens as number | undefined) ?? this.maxTokens,
          system: options.system,
          messages: [{ role: "user", content: options.prompt }],
        },
        { signal: options.signal },
      );

      for await (const event of stream) {
        if (
          event.type === "content_block_delta" &&
          event.delta.type === "text_delta"
        ) {
          yield { textDelta: event.delta.text };
        }
      }
    } catch (error) {
      throw mapAnthropicError(error);
    }
  }

  async runTools(options: RunToolsOptions) {
    try {
      const tools = (
        options.tools as Array<{
          name: string;
          description?: string;
          parameters?: unknown;
        }>
      ).map((tool) => ({
        name: tool.name,
        description: tool.description ?? tool.name,
        input_schema: (tool.parameters ?? {
          type: "object",
          properties: {},
        }) as Anthropic.Tool.InputSchema,
      }));

      const response = await this.client.messages.create(
        {
          model: (options.model as string | undefined) ?? this.model,
          max_tokens: (options.maxTokens as number | undefined) ?? this.maxTokens,
          system: options.system,
          messages: [{ role: "user", content: options.prompt }],
          tools,
        },
        { signal: options.signal },
      );

      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("");
      const toolCalls = response.content
        .filter((block) => block.type === "tool_use")
        .map((block) =>
          block.type === "tool_use"
            ? { id: block.id, name: block.name, arguments: block.input }
            : null,
        )
        .filter(Boolean);

      return { text, toolCalls };
    } catch (error) {
      throw mapAnthropicError(error);
    }
  }
}

export function createAnthropicModel(
  options?: AnthropicModelOptions,
): AnthropicModelClient {
  return new AnthropicModelClient(options);
}

function mapAnthropicError(error: unknown): unknown {
  if (
    error &&
    typeof error === "object" &&
    "status" in error &&
    (error.status === 429 || error.status === 529)
  ) {
    return new RetryableError(
      error instanceof Error ? error.message : "Anthropic rate limited",
      { cause: error },
    );
  }
  return error;
}
