export function withMfaRecoveryCors(handler, origin) {
  return async (request) => {
    const requestedOrigin = request.headers.get('origin');
    if (requestedOrigin && requestedOrigin !== origin) {
      return Response.json(
        { outcome: 'forbidden_origin' },
        {
          status: 403,
          headers: {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      );
    }

    if (request.method === 'OPTIONS') {
      if (!requestedOrigin || !origin) {
        return new Response(null, {
          status: 403,
          headers: {
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
      return new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
          'Vary': 'Origin',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    const result = await handler(request);
    const headers = new Headers(result.headers);
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    if (requestedOrigin && origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      headers.set('Vary', 'Origin');
    }
    return new Response(result.body, { status: result.status, headers });
  };
}
