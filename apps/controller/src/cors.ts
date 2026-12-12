import type { FastifyInstance } from "fastify";

/**
 * Lets a web player hosted on another site (PLAYER_URL, CORS_ORIGINS) call
 * the API from the browser. When the player is served by djarr's own edge
 * nothing is allowed and nothing changes: same-origin requests don't need it.
 *
 * No cookies cross sites: the admin console sends its password as a bearer
 * token and private stations send the listener key as a header or ?key=.
 */
export function cors(server: FastifyInstance, allowed: (string | RegExp)[]): void {
  if (allowed.length === 0) return;
  const ok = (origin: string) => allowed.some((a) => (typeof a === "string" ? a === origin : a.test(origin)));

  server.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (!path.startsWith("/api/") && path !== "/listen.m3u") return;
    reply.header("vary", "Origin");
    const origin = req.headers.origin;
    if (!origin || !ok(origin)) return;
    reply.header("access-control-allow-origin", origin);
    // Backups come back as a file; the console reads its name from this header.
    reply.header("access-control-expose-headers", "content-disposition");
    if (req.method === "OPTIONS") {
      reply.header("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
      reply.header("access-control-allow-headers", "authorization, content-type, x-djarr-key");
      reply.header("access-control-max-age", "86400");
      return reply.code(204).send();
    }
  });
}
