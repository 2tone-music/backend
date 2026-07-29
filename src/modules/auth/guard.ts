import { status } from "elysia";
import type { AppServices } from "../../core/app-types";
import { describeError, logger } from "../../lib/logger";
import { getSessionTokenFromRequest } from "./routes";

export async function requireSession({ services, request }: { services: AppServices; request: Request }) {
  const token = getSessionTokenFromRequest(request.headers);
  if (!token) {
    return status(401, { detail: "Missing or invalid authorization header" });
  }

  let session;
  try {
    session = await services.authService.me(token);
  } catch (error) {
    logger.error("Session lookup failed", { error: describeError(error) });
    return status(500, { detail: "Internal server error" });
  }

  if (!session) {
    return status(401, { detail: "Invalid or expired token" });
  }
}
