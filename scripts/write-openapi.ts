import { writeFile } from "node:fs/promises";

process.env.OPENAPI_GENERATE = "1";

const { app } = await import("../src/index");

const response = await app.handle(new Request("http://localhost/openapi/json"));

if (!response.ok) {
  throw new Error(`Failed to generate OpenAPI spec: ${response.status} ${response.statusText}`);
}

const spec = await response.json();
await writeFile(new URL("../openapi.json", import.meta.url), `${JSON.stringify(spec, null, 2)}\n`);
