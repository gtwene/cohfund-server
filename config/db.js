const { PrismaClient, Prisma } = require('@prisma/client');

// Serialise Decimal columns as JSON numbers (the frontend expects numbers, not strings).
Prisma.Decimal.prototype.toJSON = function toJSON() { return this.toNumber(); };

const prisma = new PrismaClient({
  log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
});

const httpError = (code, message) => Object.assign(new Error(message), { code });
const num = (v) => (v === null || v === undefined ? 0 : Number(v));
const isUniqueViolation = (err) => err?.code === 'P2002';

module.exports = { prisma, Prisma, httpError, num, isUniqueViolation };
