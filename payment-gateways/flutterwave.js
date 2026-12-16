const axios = require('axios');
const BaseGateway = require('./base');
const logger = require('../utils/logger');

class FlutterwaveGateway extends BaseGateway {
  constructor() {
    super({});
    this.name = 'flutterwave';
    this.client = axios.create({
      baseURL: 'https://api.flutterwave.com/v3',
      headers: { Authorization: `Bearer ${process.env.FLUTTERWAVE_SECRET_KEY}`, 'Content-Type': 'application/json' },
      timeout: 30000,
    });
  }
  async initializeTransaction({ email, amount, reference, metadata = {}, callbackUrl }) {
    try {
      const { data } = await this.client.post('/payments', { tx_ref: reference, amount, currency: 'GHS', redirect_url: callbackUrl, customer: { email }, meta: metadata, payment_options: 'card,mobilemoneyghana,ussd' });
      if (data.status !== 'success') throw new Error(data.message);
      return { reference, authorizationUrl: data.data.link, accessCode: reference };
    } catch (err) { throw new Error(err.response?.data?.message || 'Flutterwave init failed'); }
  }
  async verifyTransaction(reference) {
    try {
      const { data } = await this.client.get(`/transactions/${reference}/verify`);
      if (data.status !== 'success') throw new Error(data.message);
      const tx = data.data;
      return { status: tx.status === 'successful' ? 'success' : 'failed', amount: tx.amount, currency: tx.currency, reference: tx.tx_ref, paidAt: tx.created_at, metadata: tx.meta, channel: tx.payment_type, gatewayRef: tx.id, customerEmail: tx.customer?.email };
    } catch (err) { throw new Error('Flutterwave verification failed'); }
  }
  verifyWebhook(payload, signature) {
    const secret = process.env.FLUTTERWAVE_WEBHOOK_SECRET;
    if (!secret || typeof signature !== 'string') return false;
    const a = Buffer.from(signature); const b = Buffer.from(secret);
    return a.length === b.length && require('crypto').timingSafeEqual(a, b);
  }
  parseWebhookEvent(payload) { return { type: payload.event === 'charge.completed' ? 'payment.success' : payload.event, reference: payload.data?.tx_ref, amount: payload.data?.amount, status: payload.data?.status, raw: payload }; }
  async getBanks() { try { const { data } = await this.client.get('/banks/GH'); return data.data.map((b) => ({ name: b.name, code: b.code })); } catch { throw new Error('Failed to fetch banks'); } }
  async createRecipient({ name, accountNumber, bankCode }) { try { const { data } = await this.client.post('/transfers', { account_bank: bankCode, account_number: accountNumber, beneficiary_name: name, currency: 'GHS' }); return { recipientCode: data.data?.id }; } catch { throw new Error('Flutterwave createRecipient failed'); } }
  async initiateTransfer({ amount, recipient, reason, reference }) { try { const { data } = await this.client.post('/transfers', { account_bank: recipient.bankCode, account_number: recipient.accountNumber, amount, currency: 'GHS', narration: reason, reference }); return { transferCode: data.data?.id, status: data.data?.status }; } catch { throw new Error('Flutterwave transfer failed'); } }
  async resolveAccount({ accountNumber, bankCode }) { try { const { data } = await this.client.post('/accounts/resolve', { account_number: accountNumber, account_bank: bankCode }); return { accountName: data.data?.account_name, accountNumber }; } catch { throw new Error('Flutterwave resolve failed'); } }
  async refundTransaction() { logger.warn('Flutterwave: refund via dashboard'); return { status: 'manual' }; }
}
module.exports = FlutterwaveGateway;
