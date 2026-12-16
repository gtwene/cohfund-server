const axios = require('axios');
const crypto = require('crypto');
const BaseGateway = require('./base');
const logger = require('../utils/logger');

class PaystackGateway extends BaseGateway {
  constructor() {
    super({});
    this.name = 'paystack';
    this.client = axios.create({
      baseURL: 'https://api.paystack.co',
      headers: { Authorization: `Bearer ${process.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
      timeout: 30000,
    });
  }
  async initializeTransaction({ email, amount, reference, metadata = {}, callbackUrl }) {
    try {
      const { data } = await this.client.post('/transaction/initialize', {
        email, amount: Math.round(amount * 100), reference, metadata,
        callback_url: callbackUrl, currency: 'GHS',
        channels: ['card', 'bank', 'ussd', 'qr', 'mobile_money', 'bank_transfer'],
      });
      if (!data.status) throw new Error(data.message || 'Initialization failed');
      return { reference: data.data.reference, authorizationUrl: data.data.authorization_url, accessCode: data.data.access_code };
    } catch (err) {
      logger.error('Paystack initializeTransaction:', err.response?.data || err.message);
      throw new Error(err.response?.data?.message || 'Payment initialization failed');
    }
  }
  async verifyTransaction(reference) {
    try {
      const { data } = await this.client.get(`/transaction/verify/${reference}`);
      if (!data.status) throw new Error(data.message);
      const tx = data.data;
      return {
        status: tx.status === 'success' ? 'success' : 'failed', amount: tx.amount / 100,
        currency: tx.currency, reference: tx.reference, paidAt: tx.paid_at, metadata: tx.metadata,
        channel: tx.channel, gatewayRef: tx.id, customerEmail: tx.customer?.email,
      };
    } catch (err) {
      logger.error('Paystack verifyTransaction:', err.response?.data || err.message);
      throw new Error(err.response?.data?.message || 'Verification failed');
    }
  }
  async createRecipient({ type = 'ghipss', name, accountNumber, bankCode, currency = 'GHS' }) {
    try {
      const { data } = await this.client.post('/transferrecipient', { type: type.toUpperCase(), name, account_number: accountNumber, bank_code: bankCode, currency });
      if (!data.status) throw new Error(data.message);
      return { recipientCode: data.data.recipient_code };
    } catch (err) { throw new Error(err.response?.data?.message || 'Create recipient failed'); }
  }
  async initiateTransfer({ amount, recipient, reason, reference }) {
    try {
      const { data } = await this.client.post('/transfer', { source: 'balance', amount: Math.round(amount * 100), recipient, reason, reference, currency: 'GHS' });
      if (!data.status) throw new Error(data.message);
      return { transferCode: data.data.transfer_code, status: data.data.status, reference: data.data.reference };
    } catch (err) { throw new Error(err.response?.data?.message || 'Transfer failed'); }
  }
  verifyWebhook(rawBody, signature) {
    try {
      const hash = crypto.createHmac('sha512', process.env.PAYSTACK_SECRET_KEY).update(rawBody).digest('hex');
      const a = Buffer.from(hash); const b = Buffer.from(String(signature || ''));
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch { return false; }
  }
  async resolveAccount({ accountNumber, bankCode }) {
    try {
      const { data } = await this.client.get(`/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`);
      if (!data.status) throw new Error(data.message);
      return { accountName: data.data.account_name, accountNumber: data.data.account_number };
    } catch (err) { throw new Error(err.response?.data?.message || 'Account resolution failed'); }
  }
  async getBanks(country = 'ghana') {
    try {
      const { data } = await this.client.get(`/bank?country=${country}&perPage=100`);
      if (!data.status) throw new Error(data.message);
      return data.data.map((b) => ({ name: b.name, code: b.code, slug: b.slug, type: b.type }));
    } catch (err) { throw new Error('Failed to fetch banks'); }
  }
  async refundTransaction({ reference, amount }) {
    try {
      const body = { transaction: reference };
      if (amount) body.amount = Math.round(amount * 100);
      const { data } = await this.client.post('/refund', body);
      if (!data.status) throw new Error(data.message);
      return { status: data.data.status, refundRef: data.data.reference };
    } catch (err) { throw new Error(err.response?.data?.message || 'Refund failed'); }
  }
  parseWebhookEvent(payload) {
    const map = { 'charge.success': 'payment.success', 'transfer.success': 'transfer.success', 'transfer.failed': 'transfer.failed', 'refund.processed': 'refund.processed' };
    return { type: map[payload.event] || payload.event, reference: payload.data?.reference, amount: payload.data?.amount ? payload.data.amount / 100 : null, status: payload.data?.status, raw: payload };
  }
}
module.exports = PaystackGateway;
