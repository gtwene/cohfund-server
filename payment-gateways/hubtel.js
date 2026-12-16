const axios = require('axios');
const BaseGateway = require('./base');
const logger = require('../utils/logger');

class HubtelGateway extends BaseGateway {
  constructor() {
    super({});
    this.name = 'hubtel';
    const credentials = Buffer.from(`${process.env.HUBTEL_CLIENT_ID}:${process.env.HUBTEL_CLIENT_SECRET}`).toString('base64');
    this.client = axios.create({ baseURL: 'https://api.hubtel.com/v1', headers: { Authorization: `Basic ${credentials}`, 'Content-Type': 'application/json' }, timeout: 30000 });
  }
  async initializeTransaction({ email, amount, reference, metadata = {}, callbackUrl }) {
    try {
      const { data } = await this.client.post('/merchantaccount/onlinecheckout/initiate', { TotalAmount: amount, Description: metadata.description || 'Donation', CallbackUrl: callbackUrl, ReturnUrl: callbackUrl, MerchantAccountNumber: process.env.HUBTEL_MERCHANT_ACCOUNT, CancellationUrl: callbackUrl, ClientReference: reference });
      return { reference, authorizationUrl: data?.data?.checkoutUrl, accessCode: reference };
    } catch (err) { throw new Error('Hubtel initialization failed'); }
  }
  async verifyTransaction(reference) {
    try {
      const { data } = await this.client.get(`/merchantaccount/onlinecheckout/status/${reference}`);
      return { status: data?.data?.status === 'Success' ? 'success' : 'failed', amount: data?.data?.amount, currency: 'GHS', reference, paidAt: new Date().toISOString(), channel: 'mobile_money', gatewayRef: reference };
    } catch { throw new Error('Hubtel verification failed'); }
  }
  verifyWebhook() { return false; } // fail closed: no Hubtel webhook signature scheme implemented yet
  parseWebhookEvent(payload) { return { type: payload.Status === 'Success' ? 'payment.success' : 'payment.failed', reference: payload.ClientReference, amount: payload.Amount, status: payload.Status, raw: payload }; }
  async getBanks() { return []; }
  async createRecipient() { throw new Error('Hubtel: createRecipient not supported'); }
  async initiateTransfer() { throw new Error('Hubtel: transfers done via dashboard'); }
  async resolveAccount() { throw new Error('Hubtel: resolveAccount not supported'); }
  async refundTransaction() { throw new Error('Hubtel: refunds done via dashboard'); }
}
module.exports = HubtelGateway;
