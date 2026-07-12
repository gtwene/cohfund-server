require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const compression = require('compression');
const morgan = require('morgan');
const hpp = require('hpp');
const crypto = require('crypto');

const logger = require('./utils/logger');
const { errorHandler, generalLimiter, speedLimiter, requestLogger } = require('./middleware');
const routes = require('./routes');
const { initFirebase } = require('./config/firebase');

const app = express();

initFirebase();

app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim());
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV === 'development') callback(null, true);
    else callback(new Error(`CORS blocked: ${origin}`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-ID'],
}));

app.use(compression());
app.use(`/api/${process.env.API_VERSION || 'v1'}/webhooks`, express.raw({ type: 'application/json' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(hpp());
app.set('trust proxy', 1);
app.use(requestLogger);
if (process.env.NODE_ENV === 'development') app.use(morgan('dev'));
app.use('/api', generalLimiter);
app.use('/api', speedLimiter);

app.use((req, res, next) => {
  req.id = req.headers['x-request-id'] || crypto.randomUUID();
  res.setHeader('X-Request-ID', req.id);
  next();
});

app.use(`/api/${process.env.API_VERSION || 'v1'}`, routes);

app.use((req, res) => res.status(404).json({ success: false, message: `Route not found: ${req.method} ${req.path}` }));
app.use(errorHandler);

module.exports = app;
