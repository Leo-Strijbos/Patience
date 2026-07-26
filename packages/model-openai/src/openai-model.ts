import OpenAI from "openai";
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

export interface OpenAIModelOptions {
  apiKey?: string;
  model?: string;
  baseURL?: string;
  organization?: string;
  defaultHeaders?: Record<string, string>;
}

export class OpenAIModelClient implements ModelClient {
  private readonly client: OpenAI;
  private readonly model: string;

  constructor(options: OpenAIModelOptions = {}) {
    this.client = new OpenAI({
      apiKey: options.apiKey ?? process.env.OPENAI_API_KEY,
      baseURL: options.baseURL,
      organization: options.organization,
      defaultHeaders: options.defaultHeaders,
    });
    this.model = options.model ?? "gpt-4o-mini";
  }

  async generateText(options: GenerateTextOptions) {
    try {
      const started = Date.now();
      const response = await this.client.chat.completions.create(
        {
          model: (options.model as string | undefined) ?? this.model,
          messages: [
            ...(options.system
              ? [{ role: "system" as const, content: options.system }]
              : []),
            { role: "user" as const, content: options.prompt },
          ],
        },
        { signal: options.signal },
      );
      const text = response.choices[0]?.message?.content ?? "";
      return {
        text,
        usage: {
          ...response.usage,
          latencyMs: Date.now() - started,
          provider: "openai",
          model: response.model,
        },
      };
    } catch (error) {
      throw mapOpenAIError(error);
    }
  }

  async generateObject<T = unknown>(options: GenerateObjectOptions<T>) {
    try {
      const started = Date.now();
      const jsonSchema = schemaToJsonSchema(options.schema);
      const response = await this.client.chat.completions.create(
        {
          model: (options.model as string | undefined) ?? this.model,
          messages: [
            ...(options.system
              ? [{ role: "system" as const, content: options.system }]
              : []),
            {
              role: "user" as const,
              content: `${options.prompt}\n\nRespond with JSON matching the schema.`,
            },
          ],
          response_format: {
            type: "json_schema",
            json_schema: {
              name: "patience_object",
              schema: jsonSchema,
              strict: false,
            },
          },
        },
        { signal: options.signal },
      );

      const text = response.choices[0]?.message?.content ?? "{}";
      const raw = extractJsonObject(text);
      const object = parseAgainstSchema<T>(options.schema, raw);
      return {
        object,
        usage: {
          ...response.usage,
          latencyMs: Date.now() - started,
          provider: "openai",
          model: response.model,
        },
      };
    } catch (error) {
      throw mapOpenAIError(error);
    }
  }

  async *streamText(options: StreamTextOptions) {
    try {
      const stream = await this.client.chat.completions.create(
        {
          model: (options.model as string | undefined) ?? this.model,
          stream: true,
          messages: [
            ...(options.system
              ? [{ role: "system" as const, content: options.system }]
              : []),
            { role: "user" as const, content: options.prompt },
          ],
        },
        { signal: options.signal },
      );

      for await (const chunk of stream) {
        const textDelta = chunk.choices[0]?.delta?.content;
        if (textDelta) yield { textDelta };
      }
    } catch (error) {
      throw mapOpenAIError(error);
    }
  }

  async runTools(options: RunToolsOptions) {
    try {
      const tools = (
        options.tools as Array<{
          name: string;
          description?: string;
          parameters?: Record<string, unknown>;
        }>
      ).map((tool) => ({
        type: "function" as const,
        function: {
          name: tool.name,
          description: tool.description,
          parameters: (tool.parameters ?? {
            type: "object",
            properties: {},
          }) as Record<string, unknown>,
        },
      }));

      const response = await this.client.chat.completions.create(
        {
          model: (options.model as string | undefined) ?? this.model,
          messages: [
            ...(options.system
              ? [{ role: "system" as const, content: options.system }]
              : []),
            { role: "user" as const, content: options.prompt },
          ],
          tools: tools as OpenAI.Chat.Completions.ChatCompletionTool[],
        },
        { signal: options.signal },
      );

      const message = response.choices[0]?.message;
      const toolCalls = (message?.tool_calls ?? [])
        .filter(
          (call): call is OpenAI.Chat.Completions.ChatCompletionMessageFunctionToolCall =>
            call.type === "function",
        )
        .map((call) => ({
          id: call.id,
          name: call.function.name,
          arguments: safeJson(call.function.arguments),
        }));

      return {
        text: message?.content ?? "",
        toolCalls,
      };
    } catch (error) {
      throw mapOpenAIError(error);
    }
  }
}

export function createOpenAIModel(options?: OpenAIModelOptions): OpenAIModelClient {
  return new OpenAIModelClient(options);
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function mapOpenAIError(error: unknown): unknown {
  if (
    error &&
    typeof error === "object" &&
    "status" in error &&
    (error.status === 429 || error.status === 503)
  ) {
    return new RetryableError(
      error instanceof Error ? error.message : "OpenAI rate limited",
      { cause: error },
    );
  }
  return error;
}
