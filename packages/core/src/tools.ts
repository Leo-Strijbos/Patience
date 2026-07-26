export interface ToolDefinition<TInput = unknown, TOutput = unknown> {
  name: string;
  description: string;
  input: unknown;
  output?: unknown;
  execute: (input: TInput) => Promise<TOutput> | TOutput;
}

export interface DefinedTool<TInput = unknown, TOutput = unknown>
  extends ToolDefinition<TInput, TOutput> {
  readonly kind: "inline";
}

export function defineTool<TInput = unknown, TOutput = unknown>(
  definition: ToolDefinition<TInput, TOutput>,
): DefinedTool<TInput, TOutput> {
  return {
    kind: "inline",
    ...definition,
  };
}

export class ToolRegistry {
  private readonly tools = new Map<string, DefinedTool>();

  constructor(tools: DefinedTool[] = []) {
    for (const tool of tools) {
      this.register(tool);
    }
  }

  register(tool: DefinedTool): void {
    this.tools.set(tool.name, tool);
  }

  get(name: string): DefinedTool | undefined {
    return this.tools.get(name);
  }

  list(): DefinedTool[] {
    return [...this.tools.values()];
  }

  async call<TOutput = unknown>(name: string, input: unknown): Promise<TOutput> {
    const tool = this.tools.get(name);
    if (!tool) {
      throw new Error(`Unknown tool: ${name}`);
    }
    return (await tool.execute(input)) as TOutput;
  }
}
