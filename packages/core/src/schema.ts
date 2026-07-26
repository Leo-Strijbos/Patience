/** Minimal schema helpers for structured model output. */

export function schemaToJsonSchema(schema: unknown): Record<string, unknown> {
  if (
    schema &&
    typeof schema === "object" &&
    "toJSONSchema" in schema &&
    typeof (schema as { toJSONSchema: () => unknown }).toJSONSchema === "function"
  ) {
    return (schema as { toJSONSchema: () => Record<string, unknown> }).toJSONSchema();
  }
  if (
    schema &&
    typeof schema === "object" &&
    ("type" in schema || "properties" in schema || "$schema" in schema)
  ) {
    return schema as Record<string, unknown>;
  }
  return {
    type: "object",
    additionalProperties: true,
  };
}

export function parseAgainstSchema<T>(schema: unknown, value: unknown): T {
  if (
    schema &&
    typeof schema === "object" &&
    "parse" in schema &&
    typeof (schema as { parse: (v: unknown) => T }).parse === "function"
  ) {
    return (schema as { parse: (v: unknown) => T }).parse(value);
  }
  return value as T;
}

export function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(trimmed.slice(start, end + 1));
    }
    throw new Error("Model response did not contain valid JSON");
  }
}
