#!/usr/bin/env node
import { SqliteStorage } from "@patience/storage-sqlite";
import { startInspector } from "./server.js";

const dbPath = process.argv[2] ?? "patience.db";
const port = Number(process.env.PORT ?? 8787);

const storage = new SqliteStorage({ path: dbPath });
const server = await startInspector({ storage, port });

console.log(`Patience inspector reading ${dbPath}`);
console.log(`Open ${server.url}`);
