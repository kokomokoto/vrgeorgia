import './env-bootstrap.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import mongoose from 'mongoose';
import helmet from 'helmet';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';

import authRoutes from './routes/auth.js';
import propertyRoutes from './routes/properties.js';
import agentRoutes from './routes/agents.js';
import messageRoutes from './routes/messages.js';
import adminRoutes from './routes/admin.js';
import contentRoutes from './routes/content.js';
import analyticsRoutes from './routes/analytics.js';
import agentRequestRoutes from './routes/agentRequests.js';
import searcherRoutes from './routes/searcher.js';
import tourApiRoutes from './routes/tourApi.js';
import tourEmbedRoutes from './routes/tourEmbed.js';
import mediaRoutes from './routes/media.js';
import { attachTourUi } from './tourUiServer.js';
import {
  getPublicCacheStats,
  invalidatePublicCacheOnWrite,
  publicMicroCache,
} from './middleware/publicCache.js';
import {
  attachProductionTourProxy,
  shouldUseProductionTourProxy,
} from './tourProductionProxy.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

const PORT = process.env.PORT || 5000;
const HOST = '0.0.0.0';
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vrgeorgia';
const NODE_ENV = process.env.NODE_ENV || 'development';

if (NODE_ENV === 'production' && !process.env.MONGODB_URI) {
  console.error(
    'FATAL: MONGODB_URI is required in production (e.g. MongoDB Atlas connection string).'
  );
  process.exit(1);
}

// ──── Security (მხოლოდ API — Next.js tour UI-ს სჭირდება inline scripts, iframe /v/) ────
const apiHelmet = helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
});
app.use('/api', apiHelmet);
app.use('/uploads', apiHelmet);

// Trust proxy on Render.com (required for rate-limit behind reverse proxy)
app.set('trust proxy', 1);

// CORS: production-ზე მხოლოდ ჩვენი დომენი, dev-ზე ყველა
const defaultDevOrigins = [
  'http://localhost:3000',
  'http://localhost:3002',
  'http://localhost:3003',
  'http://localhost:3007',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:3002',
];
const defaultProdOrigins = [
  'https://vrgeorgia.ge',
  'https://www.vrgeorgia.ge',
  'https://staging.vrgeorgia.ge',
  'https://vhome.ge',
  'https://www.vhome.ge',
  'https://api.vhome.ge',
  'https://vrgeorgia.onrender.com',
  'https://vrgeorgia-frontend.onrender.com',
  'https://vrgeorgia-tour-builder.onrender.com',
  'https://vhome-mocha.vercel.app',
  // ლოკალური frontend → production API (Design Mode სინქი)
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];
const allowedOriginsRaw = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean)
  : NODE_ENV === 'production'
    ? defaultProdOrigins
    : defaultDevOrigins;

/** ლოკალური Design Mode / frontend ყოველთვის უნდა ელაპარაკოს production API-ს CORS-ით */
const LOCAL_DEV_FRONTENDS = [
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];
const allowedOrigins = [...allowedOriginsRaw];
for (const o of LOCAL_DEV_FRONTENDS) {
  if (!allowedOrigins.includes(o)) allowedOrigins.push(o);
}

/**
 * CORS: browsers from unknown origins get a clean 403 JSON (not a 500 stack
 * trace); server-to-server / same-origin requests without an Origin header pass.
 * Public read-only GET endpoints stay readable (they are the documented public API),
 * but no credentials / write methods are granted to foreign origins.
 */
const PUBLIC_READ_ONLY_PREFIXES = [
  '/api/properties',
  '/api/agents',
  '/api/health',
  '/api/currency',
  '/api/media',
];

function corsOriginCheck(origin, cb) {
  if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
  const err = new Error('CORS not allowed');
  err.status = 403;
  err.code = 'CORS_ORIGIN_REJECTED';
  return cb(err);
}

app.use((req, res, next) => {
  if (NODE_ENV !== 'production') return cors({ origin: true, credentials: true })(req, res, next);

  const origin = req.headers.origin;
  const isPublicRead =
    (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') &&
    PUBLIC_READ_ONLY_PREFIXES.some((p) => req.path === p || req.path.startsWith(`${p}/`));

  if (origin && !allowedOrigins.includes(origin) && isPublicRead) {
    // Anonymous read access for public data: no credentials, GET only.
    return cors({ origin: true, credentials: false, methods: ['GET', 'HEAD', 'OPTIONS'] })(req, res, next);
  }
  return cors({ origin: corsOriginCheck, credentials: true })(req, res, next);
});

/**
 * ლიმიტის გასაღები: ავტორიზებულ მომხმარებელს — მისივე id, სხვას — IP.
 *
 * მხოლოდ IP-ზე დაყრდნობა ერთ ოფისში მჯდომ აგენტებს (ერთი NAT მისამართი) აიძულებდა
 * საერთო ლიმიტის გაზიარებას, რაც ატვირთვის შუაში 429-ს იწვევდა.
 */
function rateLimitKey(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    const token = auth.slice(7);
    const payload = token.split('.')[1];
    if (payload) {
      try {
        const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (decoded?.sub) return `u:${decoded.sub}`;
      } catch {
        /* არავალიდური ტოკენი — IP-ზე გადავდივართ */
      }
    }
  }
  // ipKeyGenerator — IPv6 ქვექსელის ნორმალიზაცია, თორემ ლიმიტი ადვილად შემოვლადია
  return `ip:${ipKeyGenerator(req.ip)}`;
}

/** ატვირთვა ერთ ობიექტზე ათეულობით მოთხოვნაა — ეს გზები ცალკე, ფართო ლიმიტზეა */
const UPLOAD_PATH_RE = /^\/properties(\/[^/]+)?(\/photos)?\/?$/;

// Rate limiting (ლოკალურ dev-ში გამორთული — HMR/Strict Mode არ აჯერებს 429-ს)
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: NODE_ENV === 'production' ? 1200 : 10_000,
  keyGenerator: rateLimitKey,
  skip: (req) =>
    NODE_ENV !== 'production' ||
    // ფოტოების ატვირთვა/შენახვა საკუთარ, უფრო ფართო ლიმიტზეა
    (req.method === 'POST' && UPLOAD_PATH_RE.test(req.path)),
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' }
});

// ატვირთვის გზები: ერთი ობიექტი = 1 create + 8-მდე ფოტო-პაკეტი, ამიტომ ლიმიტი მაღალია
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: NODE_ENV === 'production' ? 600 : 10_000,
  keyGenerator: rateLimitKey,
  skip: () => NODE_ENV !== 'production',
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'ატვირთვის ლიმიტი ამოიწურა. სცადეთ 15 წუთში.' }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20, // ავტორიზაცია: 20 ცდა 15 წუთში
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many login attempts, please try again later.' }
});

app.use(morgan(NODE_ENV === 'production' ? 'combined' : 'dev'));
app.use(express.json({ limit: '2mb' }));

// Serve uploaded images with cache headers
const uploadsDir = path.resolve(__dirname, '..', 'uploads');
app.use('/uploads', express.static(uploadsDir, {
  maxAge: NODE_ENV === 'production' ? '7d' : 0,
  etag: true
}));

app.get('/api/health', (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const mem = process.memoryUsage();
  const toMb = (n) => Math.round(n / 1024 / 1024);
  res.set('Cache-Control', 'no-store');
  res.status(dbReady ? 200 : 503).json({
    ok: dbReady,
    env: NODE_ENV,
    db: dbReady ? 'connected' : 'disconnected',
    memoryMb: { rss: toMb(mem.rss), heapUsed: toMb(mem.heapUsed), external: toMb(mem.external) },
    publicCache: getPublicCacheStats(),
  });
});

/** ერთი კურსი სორტისთვის და UI კონვერტაციისთვის */
app.get('/api/currency/rate', async (_req, res) => {
  try {
    const { getUsdToGelRate } = await import('./utils/currency.js');
    const usdToGel = await getUsdToGelRate();
    res.json({ usdToGel });
  } catch (err) {
    console.error('currency rate error:', err);
    res.status(500).json({ usdToGel: 2.75 });
  }
});

// Rate limit on auth routes (login/register brute-force protection)
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.post('/api/properties', uploadLimiter);
app.post('/api/properties/:id/photos', uploadLimiter);
app.use('/api', apiLimiter);

// Public read cache: anonymous visitors share one DB query per 30s per query shape.
app.use(invalidatePublicCacheOnWrite);
app.get(
  [
    '/api/properties',
    '/api/properties/stats',
    '/api/agents',
    '/api/content/branding',
    '/api/content/home-design',
    '/api/content/faq',
    '/api/content/about',
    '/api/content/services',
  ],
  publicMicroCache()
);

// Embed tour link handoff — always local (not proxied to production in dev)
app.use('/api', tourEmbedRoutes);

// Dev: მხოლოდ /v/ + published GET → production (ნახვა). ტურის შექმნა/რედაქტირება ლოკალურია.
if (shouldUseProductionTourProxy()) {
  attachProductionTourProxy(app);
}

// media/raw — WebGL 360 / tour panoramas (CORS proxy for R2)
app.use('/api', mediaRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/properties', propertyRoutes);
app.use('/api/agents', agentRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/content', contentRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/agent-requests', agentRequestRoutes);
app.use('/api/searcher', searcherRoutes);
// ყოველთვის ლოკალური tour API — create/edit არ უნდა იყოს დამოკიდებული Render-ზე
app.use('/api', tourApiRoutes);
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

/**
 * ატვირთვის იდემპოტენტობა DB დონეზე unique ინდექსზეა დამოკიდებული. autoIndex
 * ავტომატურად აშენებს, მაგრამ ჩავარდნა უხმოდ ხდება — მაშინ პარალელური ორმაგი
 * დაჭერა ისევ დუბლიკატს შექმნიდა. ამიტომ სტარტზე ცხადად ვამოწმებთ და ვლოგავთ.
 */
async function verifyIdempotencyIndex() {
  try {
    const { Property } = await import('./models/Property.js');
    await Property.init();
    const indexes = await Property.collection.indexes();
    const found = indexes.find(
      (i) => i.key?.userId === 1 && i.key?.clientRequestId === 1 && i.unique
    );
    if (found) {
      console.log('Upload idempotency index: ok');
    } else {
      console.error(
        'WARNING: upload idempotency index (userId + clientRequestId) is missing — ' +
          'concurrent double-submits may create duplicate properties.'
      );
    }
  } catch (err) {
    console.error('Upload idempotency index check failed:', err.message);
  }
}

function isMongoNetworkBlip(err) {
  if (!err) return false;
  const name = err.name || '';
  const code = err.code || err.cause?.code || '';
  const msg = String(err.message || err.cause?.message || '');
  return (
    name === 'MongoNetworkError' ||
    name === 'MongoServerSelectionError' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ECONNREFUSED' ||
    /ECONNRESET|ETIMEDOUT|ECONNREFUSED|topology was destroyed|connection.*closed/i.test(msg)
  );
}

let reconnectTimer = null;
async function reconnectMongo() {
  if (reconnectTimer) return;
  if (mongoose.connection.readyState === 1 || mongoose.connection.readyState === 2) return;
  reconnectTimer = setTimeout(async () => {
    reconnectTimer = null;
    try {
      console.warn('MongoDB: reconnecting…');
      await mongoose.connect(MONGODB_URI);
      console.log('MongoDB: reconnected');
    } catch (err) {
      console.error('MongoDB: reconnect failed:', err.message);
      reconnectMongo();
    }
  }, 2000);
}

async function start() {
  mongoose.connection.on('error', (err) => {
    // არ ვუშვებთ პროცესს — Atlas/ქსელის blip ხშირად ECONNRESET-ით მოდის
    console.error('MongoDB connection error:', err.message || err);
  });
  mongoose.connection.on('disconnected', () => {
    console.warn('MongoDB disconnected — will reconnect');
    reconnectMongo();
  });
  mongoose.connection.on('reconnected', () => {
    console.log('MongoDB reconnected');
  });

  await mongoose.connect(MONGODB_URI, {
    serverSelectionTimeoutMS: 15_000,
    heartbeatFrequencyMS: 10_000,
    maxPoolSize: 10,
  });
  console.log('Connected to MongoDB');
  console.log(`Environment: ${NODE_ENV}`);

  await verifyIdempotencyIndex();

  const { purgeExpiredPropertyArchives } = await import('./services/propertyArchive.js');
  const { purgeExpiredTourTrash } = await import('./services/tour/tourTrash.js');
  const runArchivePurge = () => {
    purgeExpiredPropertyArchives().catch((err) => {
      console.error('Archive purge failed:', err?.message || err);
    });
    purgeExpiredTourTrash().catch((err) => {
      console.error('Tour trash purge failed:', err?.message || err);
    });
  };
  console.log('Archive purge scheduled: listings archived longer than 30 days');
  console.log('Tour trash purge scheduled: 3D tours in trash longer than 30 days');
  runArchivePurge();
  setInterval(runArchivePurge, 6 * 60 * 60 * 1000);

  await attachTourUi(app);

  app.use((err, _req, res, _next) => {
    if (err?.code === 'CORS_ORIGIN_REJECTED' || err?.message === 'CORS not allowed') {
      // Expected client error — no stack trace noise, clean 4xx for the browser.
      return res.status(403).json({ message: 'Origin not allowed', code: 'CORS_ORIGIN_REJECTED' });
    }
    const status = Number(err?.status || err?.statusCode) || 500;
    if (status >= 500) console.error('Unhandled error:', err);
    res.status(status).json({
      message: status >= 500 && NODE_ENV === 'production' ? 'Internal server error' : err.message
    });
  });

  const server = app.listen(PORT, HOST, () =>
    console.log(`Server listening on http://${HOST}:${PORT} (API + tour UI)`)
  );

  // Render-ის reverse proxy keep-alive კავშირს ჩვენზე დიდხანს ინახავს. Node-ის
  // ნაგულისხმევი keepAliveTimeout (5 წმ) ფოტო-პაკეტებს შორის პაუზაზე სოკეტს კეტავს,
  // proxy კი იმავე სოკეტზე აგზავნის შემდეგ POST-ს → კავშირი წყდება პასუხის გარეშე
  // და ბრაუზერი ხედავს "სერვერთან კავშირი ვერ მოხერხდა"-ს. headersTimeout ყოველთვის
  // keepAliveTimeout-ზე მეტი უნდა იყოს.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  // ერთი ფოტო-პაკეტის დამუშავება (sharp + Cloudinary) ნელ ინსტანსზე წუთებს იღებს
  server.requestTimeout = 300_000;
  // სოკეტის უმოქმედობის ტაიმერი გამორთული — მოთხოვნის ლიმიტს requestTimeout წყვეტს
  server.setTimeout(0);
}

// Mongo driver ხანდახან ECONNRESET-ს uncaughtException-ად აგდებს — პროცესი კვდებოდა
// და `node --watch` ფაილის ცვლილებამდე აღარ იწყებდა → FE: "სერვერთან კავშირი ვერ მოხერხდა".
process.on('uncaughtException', (err) => {
  if (isMongoNetworkBlip(err)) {
    console.error('MongoDB network blip (kept alive):', err.message || err);
    reconnectMongo();
    return;
  }
  console.error('Uncaught exception — exiting:', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  if (isMongoNetworkBlip(reason)) {
    console.error('MongoDB network rejection (kept alive):', reason?.message || reason);
    reconnectMongo();
    return;
  }
  console.error('Unhandled rejection:', reason);
});

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
