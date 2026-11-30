/**
 * UptimeRobot Status Page Proxy for Cloudflare Workers
 *
 * If your Worker uses the ES Module syntax instead of the service-worker syntax,
 * replace:
 *     addEventListener('fetch', event => { event.respondWith(handleRequest(event.request)); });
 * with:
 *     export default { fetch: request => handleRequest(request) };
 */

// Website you intended to retrieve for users.
const upstream = 'stats.uptimerobot.com'

// Custom pathname for the upstream website.
const upstream_path = '/y9wlqUkQK'

// Website you intended to retrieve for users using mobile devices.
const upstream_mobile = 'stats.uptimerobot.com'

// Custom domain for the UptimeRobot RSS website.
const rss_domain = 'rss.uptimerobot.com'

// Custom pathname for the UptimeRobot RSS website.
const rss_path = '/u1670178-c194c09553de8b8107de0032f7e05956'

// Countries and regions where you wish to suspend your service.
// const blocked_region = ['CN', 'KP', 'SY', 'PK', 'CU']
const blocked_region = []

// IP addresses which you wish to block from using your service.
const blocked_ip_address = ['0.0.0.0', '127.0.0.1']

// Whether to use HTTPS protocol for upstream address.
const https = true

// Whether to disable cache. Only HTML is affected; hashed assets keep the
// upstream cache headers so repeat visits stay fast.
const disable_cache = true

// Whether the proxied page may be embedded in an iframe. Upstream sends
// "X-Frame-Options: DENY" and a CSP with frame-ancestors, both are removed
// when this is true.
const allow_embed = true

// Replace texts. '$upstream' and '$custom_domain' are placeholders.
const replace_dict = {
    '$upstream': '$custom_domain',
    '//google.com': ''
}

// Content types whose body we rewrite (lowercase, charset stripped).
const REWRITABLE_TYPES = [
    'text/html',
    'application/xhtml+xml',
    'text/css',
    'text/javascript',
    'application/javascript',
    'application/x-javascript',
    'text/ecmascript',
    'application/ecmascript',
    'application/json',
    'application/manifest+json',
    'application/ld+json',
    'text/xml',
    'application/xml',
    'application/rss+xml',
    'application/atom+xml',
    'image/svg+xml'
]

addEventListener('fetch', event => {
    event.respondWith(handleRequest(event.request))
})

async function handleRequest(request) {
    const region = (request.headers.get('cf-ipcountry') || '').toUpperCase()
    const ip_address = request.headers.get('cf-connecting-ip') || ''
    const user_agent = request.headers.get('user-agent') || ''

    const url = new URL(request.url)
    // The hostname the visitor used, i.e. the domain this Worker is bound to.
    const custom_host = url.hostname
    const custom_origin = url.protocol + '//' + custom_host

    if (blocked_region.includes(region)) {
        return new Response('Access denied: WorkersProxy is not available in your region yet.', {
            status: 403
        })
    }

    if (blocked_ip_address.includes(ip_address)) {
        return new Response('Access denied: Your IP address is blocked by WorkersProxy.', {
            status: 403
        })
    }

    // Answer CORS preflight locally instead of forwarding it upstream.
    if (request.method === 'OPTIONS') {
        const preflight_headers = new Headers()
        applyCors(preflight_headers, request)
        preflight_headers.set('access-control-max-age', '86400')
        return new Response(null, { status: 204, headers: preflight_headers })
    }

    url.protocol = https ? 'https:' : 'http:'

    let target_host = (await device_status(user_agent)) ? upstream : upstream_mobile

    // ---- Path mapping ----
    // Every path is forwarded as is, token included, so links such as
    // /y9wlqUkQK/782591823 work exactly like they do upstream. The page builds
    // monitor links from window.location.href, so the token has to be visible
    // in the address bar; "/" redirects to it instead of hiding it.
    if (url.pathname === '/') {
        return new Response(null, {
            status: 307,
            headers: { 'Location': upstream_path + url.search }
        })
    }

    if (url.pathname === '/rss' || url.pathname === '/rss/') {
        // Subscribe at https://<your-domain>/rss
        target_host = rss_domain
        url.pathname = rss_path
    }

    url.host = target_host

    // ---- Build the upstream request ----
    const request_headers = new Headers(request.headers)
    // Workers derive Host from the URL; a manually set Host is ignored/rejected.
    request_headers.delete('host')
    // Drop Origin so upstream treats this as an ordinary same-site request.
    request_headers.delete('origin')
    request_headers.delete('referer')
    request_headers.set('referer', custom_origin + '/')
    if (!request_headers.has('accept')) request_headers.set('accept', '*/*')

    // Rebuild the request so method, body and streaming are preserved, and
    // handle redirects ourselves instead of following them to the bare domain.
    const base_request = new Request(url.toString(), request)
    const upstream_request = new Request(base_request, {
        headers: request_headers,
        redirect: 'manual'
    })

    let original_response
    try {
        original_response = await fetch(upstream_request)
    } catch (e) {
        return new Response('Proxy error: ' + (e && e.message ? e.message : e), { status: 502 })
    }

    // Pass WebSocket upgrades straight through.
    const connection_upgrade = (request_headers.get('upgrade') || '').toLowerCase()
    if (connection_upgrade === 'websocket') {
        return original_response
    }

    const status = original_response.status
    const new_response_headers = new Headers(original_response.headers)

    // ---- Response headers ----
    // Upstream CSP is "default-src 'self'" and would fight the rewritten page.
    new_response_headers.delete('content-security-policy')
    new_response_headers.delete('content-security-policy-report-only')
    new_response_headers.delete('clear-site-data')
    new_response_headers.delete('strict-transport-security')
    new_response_headers.delete('cross-origin-opener-policy')
    new_response_headers.delete('cross-origin-embedder-policy')
    new_response_headers.delete('cross-origin-resource-policy')

    if (allow_embed) {
        // Upstream sends DENY / SAMEORIGIN, which blocks embedding the page.
        new_response_headers.delete('x-frame-options')
    }

    applyCors(new_response_headers, request)

    // Rewrite redirects so they stay on the proxy domain.
    const location = new_response_headers.get('location')
    if (location) {
        new_response_headers.set('location',
            rewriteText(location, url.protocol, target_host, custom_origin, custom_host))
    }

    // Headers that may point back at the upstream origin.
    for (const header_name of ['x-pjax-url', 'content-location']) {
        const value = new_response_headers.get(header_name)
        if (value && value.indexOf(target_host) !== -1) {
            new_response_headers.set(header_name,
                rewriteText(value, url.protocol, target_host, custom_origin, custom_host))
        }
    }

    // ---- Body rewriting ----
    const content_type = new_response_headers.get('content-type') || ''
    // "text/html; charset=utf-8" must match "text/html" (case-insensitive).
    const mime_type = content_type.split(';')[0].trim().toLowerCase()
    const has_no_body = status === 204 || status === 304 || request.method === 'HEAD'

    if (has_no_body || !REWRITABLE_TYPES.includes(mime_type)) {
        if (disable_cache) new_response_headers.set('cache-control', 'no-store')
        return new Response(has_no_body ? null : original_response.body, {
            status,
            headers: new_response_headers
        })
    }

    let text = await original_response.text()
    text = rewriteText(text, url.protocol, target_host, custom_origin, custom_host)

    // Legacy patch: the old bundle built URLs as "pageUrl + ...". Newer Vite
    // bundles may not need it, applying it is harmless when it does not match.
    if (mime_type.indexOf('javascript') !== -1 || mime_type.indexOf('ecmascript') !== -1) {
        text = text.replace(/pageUrl\s*\+\s*/g, 'pageUrl + \'' + upstream_path + '\' + ')
    }

    new_response_headers.delete('content-length')   // the body changed
    new_response_headers.delete('content-encoding') // fetch already decompressed it
    new_response_headers.delete('etag')
    new_response_headers.delete('content-md5')
    new_response_headers.delete('accept-ranges')

    if (disable_cache) {
        if (mime_type === 'text/html' || mime_type === 'application/xhtml+xml') {
            new_response_headers.set('cache-control', 'no-store')
        }
    }

    return new Response(text, { status, headers: new_response_headers })
}

/**
 * Rewrite every reference to the upstream origin so the browser loads the
 * asset through this Worker instead of hitting the upstream domain directly.
 */
function rewriteText(text, protocol, target_host, custom_origin, custom_host) {
    if (!text) return text

    const custom_base = custom_origin.replace(/\/$/, '')

    // Paths are never touched, only the host: /y9wlqUkQK/782591823 keeps its
    // token and therefore keeps working as an upstream path.

    // 1. RSS prefix: https://rss.uptimerobot.com/u1670... -> https://<your-domain>/rss
    text = replaceAll(text, protocol + '//' + rss_domain + rss_path, custom_base + '/rss')

    // 2. Origin: https://stats.uptimerobot.com -> https://<your-domain>
    text = replaceAll(text, protocol + '//' + target_host, custom_base)

    // 3. Protocol relative: //stats.uptimerobot.com -> //<your-domain>
    text = replaceAll(text, '//' + target_host, '//' + custom_host)

    // 4. The other upstream domains (mobile / RSS) pointing at each other.
    for (const other_domain of [upstream, upstream_mobile, rss_domain]) {
        if (!other_domain || other_domain === target_host) continue
        text = replaceAll(text, protocol + '//' + other_domain, custom_base)
        text = replaceAll(text, '//' + other_domain, '//' + custom_host)
    }

    // 5. User supplied replace_dict.
    for (const key of Object.keys(replace_dict)) {
        let search = key
        let replacement = replace_dict[key]
        if (search === '$upstream') search = target_host
        if (search === '$custom_domain') search = custom_host
        if (replacement === '$upstream') replacement = target_host
        if (replacement === '$custom_domain') replacement = custom_host
        if (!search || search === replacement) continue
        text = replaceAll(text, search, replacement)
    }

    return text
}

function replaceAll(text, search, replacement) {
    if (!search || search === replacement) return text
    return text.split(search).join(replacement)
}

/**
 * "*" may not be combined with credentials, so echo the request Origin back
 * when there is one. Preflight requests are answered locally.
 */
function applyCors(headers, request) {
    const origin = request.headers.get('origin')

    if (origin) {
        headers.set('access-control-allow-origin', origin)
        headers.set('access-control-allow-credentials', 'true')
        mergeVary(headers, 'Origin')
    } else {
        headers.set('access-control-allow-origin', '*')
    }

    headers.set('access-control-allow-methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS')

    const requested_headers = request.headers.get('access-control-request-headers')
    headers.set('access-control-allow-headers', requested_headers || '*')
    headers.set('access-control-expose-headers', 'content-length, content-type, location')
    mergeVary(headers, 'Access-Control-Request-Headers')
}

// Append a token to the existing Vary header without duplicating it.
function mergeVary(headers, value) {
    const current = headers.get('vary')
    if (!current) {
        headers.set('vary', value)
        return
    }
    const parts = current.split(',').map(part => part.trim().toLowerCase())
    if (parts.indexOf(value.toLowerCase()) === -1) {
        headers.set('vary', current + ', ' + value)
    }
}

function device_status(user_agent_info) {
    var agents = ['Android', 'iPhone', 'SymbianOS', 'Windows Phone', 'iPad', 'iPod']
    var flag = true
    for (var v = 0; v < agents.length; v++) {
        if (user_agent_info.indexOf(agents[v]) > -1) {
            flag = false
            break
        }
    }
    return flag
}