import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { databaseConfig } from "../config";
import * as schema from "./schema";

export const postgresClient = postgres(databaseConfig.url, {
  max: databaseConfig.maxConnections,
  prepare: false
});

export const db = drizzle(postgresClient, { schema });
