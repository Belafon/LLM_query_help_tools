// The backend runs scripts, so only this PC and the app's own page may talk to it.
const LOOPBACK_HOST = '127.0.0.1';
const FRONTEND_PORT = process.env.FRONTEND_PORT || 3000;
const LOCAL_NAMES = ['localhost', '127.0.0.1'];

const allowedOrigins = new Set(LOCAL_NAMES.map(name => `http://${name}:${FRONTEND_PORT}`));

// Browsers always send Origin with cross-site POSTs and WebSockets. Local tools (AHK, curl) send none.
function isAllowedOrigin(origin) {
  return !origin || allowedOrigins.has(origin);
}

// A foreign Host name means a website pointed its own domain at 127.0.0.1 (DNS rebinding).
function isLocalHostHeader(hostHeader) {
  return LOCAL_NAMES.includes((hostHeader || '').split(':')[0].toLowerCase());
}

// Images and links on other websites send no Origin, but browsers mark them with this header.
function isFromOtherWebsite(req) {
  return req.headers['sec-fetch-site'] === 'cross-site';
}

function isAllowedRequest(req) {
  return isLocalHostHeader(req.headers.host) && isAllowedOrigin(req.headers.origin) && !isFromOtherWebsite(req);
}

function requireLocalAccess(req, res, next) {
  if (isAllowedRequest(req)) return next();
  console.warn(`Blocked request from origin "${req.headers.origin || ''}", host "${req.headers.host || ''}": ${req.method} ${req.url}`);
  return res.status(403).json({ error: 'Only this PC and the app\'s own page can use this service' });
}

const corsOptions = { origin: [...allowedOrigins] };

module.exports = { LOOPBACK_HOST, corsOptions, isAllowedRequest, requireLocalAccess };
