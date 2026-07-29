import Elysia from "elysia";
import type { AppSingleton } from "../../core/app-types";

export const settingsRoutes = new Elysia<"/settings", AppSingleton>({ prefix: "/settings", normalize: "exactMirror" });
