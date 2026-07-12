class BaseGateway {
  constructor(config = {}) {
    if (new.target === BaseGateway) throw new Error('BaseGateway is abstract');
    this.config = config;
    this.name = 'base';
  }
  async initializeTransaction(p) { throw new Error(`${this.name}: initializeTransaction() not implemented`); }
  async verifyTransaction(r) { throw new Error(`${this.name}: verifyTransaction() not implemented`); }
  async initiateTransfer(p) { throw new Error(`${this.name}: initiateTransfer() not implemented`); }
  verifyWebhook(p, s) { throw new Error(`${this.name}: verifyWebhook() not implemented`); }
  async resolveAccount(p) { throw new Error(`${this.name}: resolveAccount() not implemented`); }
  async getBanks() { throw new Error(`${this.name}: getBanks() not implemented`); }
  async createRecipient(p) { throw new Error(`${this.name}: createRecipient() not implemented`); }
  async refundTransaction(p) { throw new Error(`${this.name}: refundTransaction() not implemented`); }
  parseWebhookEvent(p) { throw new Error(`${this.name}: parseWebhookEvent() not implemented`); }
}
module.exports = BaseGateway;
