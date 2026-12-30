/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

'use strict';

const http = require('http');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LISTEN_HOST = process.env.ADS_LISTEN_HOST || '0.0.0.0';
const LISTEN_PORT = Number(process.env.ADS_LISTEN_PORT || 8080);
const UPSTREAM_HOST = process.env.ADS_UPSTREAM_HOST || '127.0.0.1';
const UPSTREAM_PORT = Number(process.env.ADS_UPSTREAM_PORT || 9888);
const INTERNAL_TOKEN = process.env.ADS_INTERNAL_TOKEN || '';
const ACCESS_KEY = process.env.ADS_ACCESS_KEY || '';
const COOKIE_SECURE = String(process.env.ADS_COOKIE_SECURE || 'false').toLowerCase() === 'true';
const SESSION_COOKIE_NAME = 'ads_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const RATE_LIMIT_MAX_ATTEMPTS = 10;

// Fail-closed: require a non-empty access key of at least 12 characters.
if (!ACCESS_KEY || ACCESS_KEY.length < 12) {
	console.error('[auth-gateway] FATAL: ADS_ACCESS_KEY must be set and at least 12 characters long.');
	process.exit(1);
}

const ACCESS_KEY_DIGEST = crypto.createHash('sha256').update(ACCESS_KEY).digest();
const BOOT_SALT = crypto.randomBytes(32);
const SIGNING_KEY = crypto.createHmac('sha256', BOOT_SALT).update(ACCESS_KEY).digest();
const LOGIN_HTML = fs.readFileSync(path.join(__dirname, 'login.html'), 'utf8');

const rateLimitMap = new Map();

function setSecurityHeaders(res) {
	res.setHeader('X-Content-Type-Options', 'nosniff');
	res.setHeader('Referrer-Policy', 'no-referrer');
	res.setHeader('X-Frame-Options', 'SAMEORIGIN');
}

function parseCookies(header) {
	const result = {};
	if (!header) {
		return result;
	}
	for (const part of header.split(';')) {
		const idx = part.indexOf('=');
		if (idx > 0) {
			const k = part.slice(0, idx).trim();
			const v = part.slice(idx + 1).trim();
			result[k] = decodeURIComponent(v);
		}
	}
	return result;
}

function signSession(exp) {
	const payload = String(exp);
	const sig = crypto.createHmac('sha256', SIGNING_KEY).update(payload).digest('base64url');
	return `${payload}.${sig}`;
}

function isValidSession(cookieVal) {
	if (!cookieVal) {
		return false;
	}
	const parts = cookieVal.split('.');
	if (parts.length !== 2) {
		return false;
	}
	const [expStr, sig] = parts;
	const exp = Number(expStr);
	if (!Number.isFinite(exp) || Date.now() > exp) {
		return false;
	}
	const expected = crypto.createHmac('sha256', SIGNING_KEY).update(expStr).digest('base64url');
	const sigBuf = Buffer.from(sig);
	const expBuf = Buffer.from(expected);
	if (sigBuf.length !== expBuf.length) {
		return false;
	}
	return crypto.timingSafeEqual(sigBuf, expBuf);
}

function buildSessionCookie(value, maxAgeSec) {
	const parts = [
		`${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
		'HttpOnly',
		'SameSite=Strict',
		'Path=/',
		`Max-Age=${maxAgeSec}`
	];
	if (COOKIE_SECURE) {
		parts.push('Secure');
	}
	return parts.join('; ');
}

function checkRateLimit(ip) {
	const now = Date.now();
	const entry = rateLimitMap.get(ip);
	if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
		return { allowed: true };
	}
	return { allowed: entry.count < RATE_LIMIT_MAX_ATTEMPTS };
}

function recordFailedAttempt(ip) {
	const now = Date.now();
	const entry = rateLimitMap.get(ip);
	if (!entry || now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
		rateLimitMap.set(ip, { windowStart: now, count: 1 });
	} else {
		entry.count += 1;
	}
}

function clearRateLimit(ip) {
	rateLimitMap.delete(ip);
}

function verifyKey(candidate) {
	if (typeof candidate !== 'string' || !candidate) {
		return false;
	}
	const digest = crypto.createHash('sha256').update(candidate).digest();
	return crypto.timingSafeEqual(digest, ACCESS_KEY_DIGEST);
}

function renderLogin(res, statusCode, errorMsg) {
	setSecurityHeaders(res);
	const banner = errorMsg ? `<div class="error">${errorMsg}</div>` : '';
	const html = LOGIN_HTML.replace('<!--ERROR_BANNER-->', banner);
	res.writeHead(statusCode, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
	res.end(html);
}

function injectInternalTokenCookie(cookieHeader) {
	if (!INTERNAL_TOKEN) {
		return cookieHeader || '';
	}
	const tokenPair = `vscode-tkn=${encodeURIComponent(INTERNAL_TOKEN)}`;
	return cookieHeader ? `${cookieHeader}; ${tokenPair}` : tokenPair;
}

function readRequestBody(req, maxBytes = 8192) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let total = 0;
		req.on('data', chunk => {
			total += chunk.length;
			if (total > maxBytes) {
				reject(new Error('Body too large'));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		req.on('error', reject);
	});
}

function proxyHttp(req, res) {
	const headers = { ...req.headers };
	headers.host = `${UPSTREAM_HOST}:${UPSTREAM_PORT}`;
	headers.cookie = injectInternalTokenCookie(req.headers.cookie);

	const proxyReq = http.request({
		hostname: UPSTREAM_HOST,
		port: UPSTREAM_PORT,
		path: req.url,
		method: req.method,
		headers
	}, proxyRes => {
		setSecurityHeaders(res);
		res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
		proxyRes.pipe(res);
	});

	proxyReq.on('error', () => {
		if (!res.headersSent) {
			res.writeHead(502, { 'Content-Type': 'text/plain' });
		}
		res.end('Upstream ADS web server is unavailable.');
	});

	req.pipe(proxyReq);
}

const server = http.createServer(async (req, res) => {
	const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
	const pathname = parsedUrl.pathname;

	if (pathname === '/healthz') {
		const probe = net.createConnection({ host: UPSTREAM_HOST, port: UPSTREAM_PORT });
		probe.setTimeout(1500);
		probe.once('connect', () => {
			probe.destroy();
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ status: 'ok' }));
		});
		probe.once('error', () => {
			res.writeHead(503, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ status: 'starting' }));
		});
		probe.once('timeout', () => {
			probe.destroy();
			res.writeHead(503, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify({ status: 'timeout' }));
		});
		return;
	}

	if (pathname === '/login' && req.method === 'GET') {
		return renderLogin(res, 200, '');
	}

	if (pathname === '/login' && req.method === 'POST') {
		const clientIp = req.socket.remoteAddress || 'unknown';
		if (!checkRateLimit(clientIp).allowed) {
			return renderLogin(res, 429, 'Demasiados intentos fallidos. Intenta de nuevo en 15 minutos.');
		}
		try {
			const raw = await readRequestBody(req);
			let candidate = '';
			const contentType = req.headers['content-type'] || '';
			if (contentType.includes('application/json')) {
				candidate = String(JSON.parse(raw).key || '');
			} else {
				const params = new URLSearchParams(raw);
				candidate = params.get('key') || '';
			}
			if (verifyKey(candidate)) {
				clearRateLimit(clientIp);
				const token = signSession(Date.now() + SESSION_TTL_MS);
				setSecurityHeaders(res);
				res.writeHead(303, {
					'Location': '/',
					'Set-Cookie': buildSessionCookie(token, Math.floor(SESSION_TTL_MS / 1000))
				});
				return res.end();
			}
			recordFailedAttempt(clientIp);
			return renderLogin(res, 401, 'Llave de acceso invalida.');
		} catch {
			return renderLogin(res, 400, 'Solicitud invalida.');
		}
	}

	if (pathname === '/logout' && req.method === 'POST') {
		setSecurityHeaders(res);
		res.writeHead(303, {
			'Location': '/login',
			'Set-Cookie': buildSessionCookie('', 0)
		});
		return res.end();
	}

	const cookies = parseCookies(req.headers.cookie);
	if (!isValidSession(cookies[SESSION_COOKIE_NAME])) {
		setSecurityHeaders(res);
		res.writeHead(302, { 'Location': '/login' });
		return res.end();
	}

	proxyHttp(req, res);
});

server.on('upgrade', (req, socket, head) => {
	const cookies = parseCookies(req.headers.cookie);
	if (!isValidSession(cookies[SESSION_COOKIE_NAME])) {
		socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
		socket.destroy();
		return;
	}

	const upstream = net.connect(UPSTREAM_PORT, UPSTREAM_HOST, () => {
		const updatedHeaders = { ...req.headers };
		updatedHeaders.host = `${UPSTREAM_HOST}:${UPSTREAM_PORT}`;
		updatedHeaders.cookie = injectInternalTokenCookie(req.headers.cookie);

		const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
		for (const [k, v] of Object.entries(updatedHeaders)) {
			if (v !== undefined) {
				lines.push(`${k}: ${Array.isArray(v) ? v.join(', ') : v}`);
			}
		}
		lines.push('', '');
		upstream.write(lines.join('\r\n'));
		if (head && head.length > 0) {
			upstream.write(head);
		}
		socket.pipe(upstream).pipe(socket);
	});

	upstream.on('error', () => socket.destroy());
	socket.on('error', () => upstream.destroy());
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
	console.log(`[auth-gateway] Listening on http://${LISTEN_HOST}:${LISTEN_PORT} -> upstream ${UPSTREAM_HOST}:${UPSTREAM_PORT}`);
});
