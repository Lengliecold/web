function blockedPath(pathname) {
  let p = pathname;
  try { p = decodeURIComponent(p); } catch (e) {}
  if (/^\/(?:README\.md|(?:schema(?:-[a-z]+)?|upgrade-all)\.sql|public\/|functions\/)/i.test(p)) return true;
  return /^\/\[\[path\]\]\.js$/i.test(p);
}

class AccountLink {
  element(el) {
    const cls = (el.getAttribute('class') || '').split(' ').filter(c => c && c !== 'active').join(' ');
    el.after('<a' + (cls ? ' class="' + cls + '"' : '') + ' href="/account">账号安全</a>', { html: true });
  }
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  if (blockedPath(url.pathname)) {
    return new Response('Not Found', {
      status: 404,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'x-robots-tag': 'noindex' }
    });
  }
  const res = await context.next();
  const type = res.headers.get('content-type') || '';
  if (!type.includes('text/html')) return res;
  if (url.pathname === '/account' || url.pathname === '/account.html') return res;
  return new HTMLRewriter()
    .on('a.nav-link[href="/profile.html"]', new AccountLink())
    .on('a.nav-item[href="/profile.html"]', new AccountLink())
    .transform(res);
}
