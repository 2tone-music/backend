import Elysia, { status } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { getSessionTokenFromRequest } from "../auth/routes";
import { GATEWAY_CLOSE_CODES, GATEWAY_CLOSE_REASONS, GATEWAY_HEARTBEAT_INTERVAL_MS, GATEWAY_PROTOCOL_VERSION, gatewayClientMessage, gatewayServerMessage } from "./protocol";
import { GATEWAY_BROADCAST_TOPIC, gatewayUserTopic } from "./service";

export const gatewayRoutes = new Elysia<"", AppSingleton>({ normalize: "exactMirror" })
  .resolve(async ({ services, request }) => {
    const sessionToken = getSessionTokenFromRequest(request.headers);
    const session = sessionToken ? await services.gatewayService.getSession(sessionToken) : null;
    return { session, sessionToken };
  })
  .ws("/gateway", {
    body: gatewayClientMessage,
    response: gatewayServerMessage,
    beforeHandle({ session }) {
      if (!session) {
        throw status(401, { detail: "Missing or invalid session" });
      }
    },
    open(ws) {
      const { session, services } = ws.data;
      if (!session) {
        ws.close(GATEWAY_CLOSE_CODES.policy, GATEWAY_CLOSE_REASONS.unauthorized);
        return;
      }

      services.gatewayService.registerSocket(session.userId, ws);
      ws.subscribe(gatewayUserTopic(session.userId));
      ws.subscribe(GATEWAY_BROADCAST_TOPIC);
      ws.send({
        op: "hello",
        protocolVersion: GATEWAY_PROTOCOL_VERSION,
        userId: session.userId,
        heartbeatIntervalMs: GATEWAY_HEARTBEAT_INTERVAL_MS
      });
    },
    async message(ws, message) {
      const { services, sessionToken } = ws.data;
      const session = sessionToken ? await services.gatewayService.getSession(sessionToken) : null;
      if (!session) {
        ws.close(GATEWAY_CLOSE_CODES.policy, GATEWAY_CLOSE_REASONS.sessionExpired);
        return;
      }

      switch (message.op) {
        case "ping":
          ws.send({ op: "pong" });
          break;
      }
    },
    close(ws) {
      const { session, sessionToken, services } = ws.data;
      if (session) {
        services.gatewayService.unregisterSocket(session.userId, ws);
      }
      if (sessionToken) {
        services.gatewayService.invalidateSession(sessionToken);
      }
    }
  });
