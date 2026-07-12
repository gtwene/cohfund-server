// GatewayFactory — no circular dependency
// Each gateway imports BaseGateway directly from ./base
class GatewayFactory {
  static #registry = new Map();
  static register(name, GatewayClass) { this.#registry.set(name.toLowerCase(), GatewayClass); }
  static create(name) {
    const GatewayClass = this.#registry.get(name?.toLowerCase());
    if (!GatewayClass) throw new Error(`Gateway "${name}" not registered. Available: ${[...this.#registry.keys()].join(', ')}`);
    return new GatewayClass();
  }
  static getActive() { return this.create(process.env.ACTIVE_PAYMENT_GATEWAY || 'paystack'); }
  static listAvailable() { return [...this.#registry.keys()]; }
}
const PaystackGateway = require('./paystack');
const FlutterwaveGateway = require('./flutterwave');
const HubtelGateway = require('./hubtel');
GatewayFactory.register('paystack', PaystackGateway);
GatewayFactory.register('flutterwave', FlutterwaveGateway);
GatewayFactory.register('hubtel', HubtelGateway);
module.exports = { GatewayFactory };
