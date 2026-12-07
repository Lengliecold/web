const SEC = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-resource-policy': 'same-origin'
};

function sameOrigin(request, url) {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  try {
    return new URL(origin).host === url.host ? origin : null;
  } catch (e) {
    return null;
  }
}

export async function onRequest(context) {
  const { request, next } = context;
  const url = new URL(request.url);
  const origin = sameOrigin(request, url);

  if (request.method === 'OPTIONS') {
    const h = new Headers();
    if (origin) {
      h.set('access-control-allow-origin', origin);
      h.set('access-control-allow-methods', 'GET,POST,OPTIONS');
      h.set('access-control-allow-headers', 'Content-Type');
      h.set('access-control-allow-credentials', 'true');
      h.set('vary', 'Origin');
    }
    return new Response(null, { status: 204, headers: h });
  }

  const res = await next();
  const h = new Headers(res.headers);
  for (const k of Object.keys(SEC)) h.set(k, SEC[k]);

  h.delete('access-control-allow-origin');
  h.delete('access-control-allow-credentials');
  if (origin) {
    h.set('access-control-allow-origin', origin);
    h.set('access-control-allow-credentials', 'true');
    h.set('vary', 'Origin');
  }

  if (res.status >= 500) {
    return new Response(JSON.stringify({ error: '服务器开小差了，请稍后再试' }), {
      status: res.status,
      headers: h
    });
  }

  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
