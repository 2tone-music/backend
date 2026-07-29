import { writeFile } from "node:fs/promises";
import { compile } from "json-schema-to-typescript";
import { GATEWAY_CLOSE_CODES, GATEWAY_CLOSE_REASONS, GATEWAY_PROTOCOL_VERSION, gatewayClientMessage, gatewayServerMessage } from "../src/modules/gateway/protocol";

function toJsonSchema(schema: unknown) {
  return JSON.parse(JSON.stringify(schema));
}

const options = {
  bannerComment: "",
  additionalProperties: false
};

const client = await compile(toJsonSchema(gatewayClientMessage), "GatewayClientMessage", options);
const server = await compile(toJsonSchema(gatewayServerMessage), "GatewayServerMessage", options);

const output = [
  "",
  `export const GATEWAY_PROTOCOL_VERSION = ${GATEWAY_PROTOCOL_VERSION};`,
  "",
  `export const GATEWAY_CLOSE_CODES = ${JSON.stringify(GATEWAY_CLOSE_CODES)} as const;`,
  "",
  `export const GATEWAY_CLOSE_REASONS = ${JSON.stringify(GATEWAY_CLOSE_REASONS)} as const;`,
  "",
  client.trim(),
  "",
  server.trim(),
  ""
].join("\n");

await writeFile(new URL("../ws-protocol.ts", import.meta.url), output);
console.log("Wrote ws-protocol.ts");
