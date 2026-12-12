import type { FastifyInstance } from "fastify";
import type { App } from "../app.js";
import { guestStream, tierOf } from "../access.js";

/** Called by playout on every track change. */
export function internalRoutes(server: FastifyInstance, app: App): void {
  // nginx auth_request for /stream/: private and accounts stations, and guests.
  server.get("/internal/listener-auth", async (req, reply) => {
    const original = (req.headers["x-original-uri"] as string | undefined) ?? "";
    const tier = tierOf(req, app.gate(), original);
    const ok = tier === "full" || (tier === "guest" && guestStream(original, [app.config.TALK_MOUNT, app.config.AI_MOUNT]));
    return reply.code(ok ? 204 : 401).send();
  });

  server.post("/internal/on-air", async (req, reply) => {
    if (app.config.INTERNAL_TOKEN && req.headers["x-djarr-token"] !== app.config.INTERNAL_TOKEN) {
      req.log.warn("Playout reported a track with the wrong INTERNAL_TOKEN. Set the same value on controller and playout.");
      return reply.code(401).send({ error: "unauthorized" });
    }
    const meta = (req.body ?? {}) as Record<string, string>;
    const onAir = app.onAir.report(meta);
    req.log.info(`On air: ${onAir.kind} ${onAir.title}${onAir.artist ? ` by ${onAir.artist}` : ""}`);
    return { ok: true };
  });
}
