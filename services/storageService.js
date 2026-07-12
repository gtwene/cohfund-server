const sharp = require('sharp');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const { getStorage } = require('../config/firebase');
const logger = require('../utils/logger');
const uploadImage = async (file, storagePath) => {
  try {
    const bucket = getStorage().bucket();
    const filename = `${storagePath}_${uuidv4()}.jpg`;
    const processed = await sharp(file.buffer).resize(1200, 900, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85, progressive: true }).toBuffer();
    const fileRef = bucket.file(filename);
    await fileRef.save(processed, { metadata: { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000' }, public: true });
    return `https://storage.googleapis.com/${bucket.name}/${filename}`;
  } catch (err) { logger.error('Storage upload error:', err.message); throw new Error('File upload failed'); }
};
const deleteFile = async (fileUrl) => {
  try {
    const bucket = getStorage().bucket();
    const filename = fileUrl.split(`${bucket.name}/`)[1];
    if (filename) await bucket.file(filename).delete().catch(() => {});
  } catch (err) { logger.warn('Storage delete failed:', err.message); }
};
module.exports = { uploadImage, deleteFile };
