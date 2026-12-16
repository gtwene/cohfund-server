const sharp = require('sharp');
const fs = require('fs/promises');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');

// Files live on the server's own disk (no third-party cloud).
//   <UPLOAD_DIR>/public/...   campaign images, avatars  -> served at /api/uploads/...
//   <UPLOAD_DIR>/private/...  KYC identity documents    -> never public; admin-only download endpoint
const ROOT = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'storage'));
const PUBLIC_DIR = path.join(ROOT, 'public');
const PRIVATE_DIR = path.join(ROOT, 'private');
const PUBLIC_URL_PREFIX = '/api/uploads';

const safeSegment = (s) => String(s).replace(/[^A-Za-z0-9_-]/g, '_');

const buildKey = (storagePath) => {
  const segments = String(storagePath).split('/').filter(Boolean).map(safeSegment);
  const last = segments.pop();
  return [...segments, `${last}_${uuidv4()}.jpg`].join('/');
};

const resolveInside = (base, key) => {
  const full = path.resolve(base, key);
  if (!full.startsWith(base + path.sep)) throw new Error('Invalid storage path');
  return full;
};

// Re-encoding through sharp guarantees the file really is an image and strips metadata (EXIF/GPS).
const reencode = (buffer) =>
  sharp(buffer).rotate().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85, progressive: true }).toBuffer();

const save = async (baseDir, file, storagePath) => {
  const key = buildKey(storagePath);
  const full = resolveInside(baseDir, key);
  await fs.mkdir(path.dirname(full), { recursive: true, mode: 0o750 });
  await fs.writeFile(full, await reencode(file.buffer), { mode: 0o640 });
  return key;
};

/** Public image -> returns URL path usable directly in <img src>. */
const uploadImage = async (file, storagePath) => {
  try {
    return `${PUBLIC_URL_PREFIX}/${await save(PUBLIC_DIR, file, storagePath)}`;
  } catch (err) {
    logger.error('Storage upload error:', err.message);
    throw Object.assign(new Error('File upload failed (is the file a valid image?)'), { code: 400 });
  }
};

/** Private document (KYC) -> returns an opaque storage key, not a URL. */
const uploadPrivate = async (file, storagePath) => {
  try {
    return await save(PRIVATE_DIR, file, storagePath);
  } catch (err) {
    logger.error('Private upload error:', err.message);
    throw Object.assign(new Error('File upload failed (is the file a valid image?)'), { code: 400 });
  }
};

const resolvePrivate = (key) => resolveInside(PRIVATE_DIR, key);

const deleteFile = async (fileUrl) => {
  try {
    if (!fileUrl?.startsWith(`${PUBLIC_URL_PREFIX}/`)) return;
    await fs.unlink(resolveInside(PUBLIC_DIR, fileUrl.slice(PUBLIC_URL_PREFIX.length + 1)));
  } catch (err) { logger.warn('Storage delete failed:', err.message); }
};

module.exports = { uploadImage, uploadPrivate, resolvePrivate, deleteFile, PUBLIC_DIR, PUBLIC_URL_PREFIX };
