import type { NextRequest } from 'next/server';

/**
 * Proxy de /api/* hacia la API de la billetera. Solo se usa en desarrollo local y con
 * docker-compose: en AWS el balanceador envía /api/* directo a la API (la API responde
 * también bajo /api) y este archivo no interviene. La URL se lee en tiempo de ejecución.
 */
export const dynamic = 'force-dynamic';

const HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'host', 'content-length', 'accept-encoding']);

async function proxy(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const base = (process.env.API_URL ?? 'http://localhost:4000').replace(/\/$/, '');
  const url = `${base}/${path.join('/')}${req.nextUrl.search}`;
  const headers = new Headers();
  req.headers.forEach((v, k) => {
    if (!HOP.has(k.toLowerCase())) headers.set(k, v);
  });
  const hasBody = !['GET', 'HEAD'].includes(req.method);
  try {
    const upstream = await fetch(url, {
      method: req.method,
      headers,
      body: hasBody ? await req.text() : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(15_000),
    });
    const out = new Headers();
    upstream.headers.forEach((v, k) => {
      if (!HOP.has(k.toLowerCase())) out.set(k, v);
    });
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch {
    return Response.json({ error: 'TEMPORARILY_UNAVAILABLE', message: 'La API no responde' }, { status: 503 });
  }
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as DELETE };
