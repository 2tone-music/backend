import type { SessionView } from "../auth/repository";
import { GATEWAY_CLOSE_CODES, GATEWAY_CLOSE_REASONS, type GatewayServerMessage } from "./protocol";

export const GATEWAY_BROADCAST_TOPIC = "gateway:broadcast";
export const GATEWAY_SESSION_TTL_MS = 30_000;

export function gatewayUserTopic(userId: number) {
  return `gateway:user:${userId}`;
}

type GatewayServer = {
  publish(topic: string, data: string): number;
};

type GatewaySocket = {
  close(code?: number, reason?: string): void;
};

type SessionResolver = {
  me(token: string): Promise<SessionView | null>;
};

type CachedSession = {
  session: SessionView;
  staleAt: number;
};

export class GatewayService {
  private server: GatewayServer | null = null;
  private sessions = new Map<string, CachedSession>();
  private sockets = new Map<number, Set<GatewaySocket>>();

  constructor(
    private readonly auth: SessionResolver,
    private readonly sessionTtlMs = GATEWAY_SESSION_TTL_MS
  ) {}

  bind(server: GatewayServer) {
    this.server = server;
  }

  async getSession(token: string): Promise<SessionView | null> {
    const cached = this.sessions.get(token);
    if (cached && cached.staleAt > Date.now()) {
      return cached.session;
    }

    const session = await this.auth.me(token);
    if (session) {
      this.sessions.set(token, { session, staleAt: Date.now() + this.sessionTtlMs });
    } else {
      this.sessions.delete(token);
    }
    return session;
  }

  invalidateSession(token: string) {
    this.sessions.delete(token);
  }

  kickUser(userId: number, reason: string = GATEWAY_CLOSE_REASONS.sessionRevoked) {
    for (const [token, entry] of this.sessions) {
      if (entry.session.userId === userId) {
        this.sessions.delete(token);
      }
    }

    const sockets = this.sockets.get(userId);
    if (!sockets) return;
    this.sockets.delete(userId);
    for (const socket of sockets) {
      socket.close(GATEWAY_CLOSE_CODES.policy, reason);
    }
  }

  registerSocket(userId: number, socket: GatewaySocket) {
    let set = this.sockets.get(userId);
    if (!set) {
      set = new Set();
      this.sockets.set(userId, set);
    }
    set.add(socket);
  }

  unregisterSocket(userId: number, socket: GatewaySocket) {
    const set = this.sockets.get(userId);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) {
      this.sockets.delete(userId);
    }
  }

  publishToUser(userId: number, message: GatewayServerMessage) {
    return this.publish(gatewayUserTopic(userId), message);
  }

  broadcast(message: GatewayServerMessage) {
    return this.publish(GATEWAY_BROADCAST_TOPIC, message);
  }

  private publish(topic: string, message: GatewayServerMessage) {
    if (!this.server) return 0;
    return this.server.publish(topic, JSON.stringify(message));
  }
}
