import { defineProcessor } from '../types';

export default defineProcessor({
	slug: 'polkadot-pay',
	method: 'polkadot-pay',
	label: 'Polkadot Pay',
	priority: 10,
	configKey: 'polkadotPay',
	config: {
		fields: {
			backendUrl: { kind: 'text', stripTrailingSlashes: true },
			backendApiKey: { kind: 'secret' }
		}
	}
});
