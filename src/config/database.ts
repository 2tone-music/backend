import { readPositiveIntEnv } from "./env";

export type DatabaseConfig = {
  url: string;
  maxConnections: number;
};

export const databaseConfig: DatabaseConfig = {
  url: process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/2tone",
  maxConnections: readPositiveIntEnv("DATABASE_MAX_CONNECTIONS", 10)
};
