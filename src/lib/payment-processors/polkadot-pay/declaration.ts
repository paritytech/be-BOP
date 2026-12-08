import { defineProcessor } from '../types';

// The prototype currently supports this test network only.
export const BUILT_IN_NETWORK = 'paseo-next-v2';

export default defineProcessor({
	slug: 'polkadot-pay',
	method: 'polkadot-pay',
	label: 'Polkadot Pay',
	priority: 10,
	configKey: 'polkadotPay',
	config: {
		fields: {
			mode: { kind: 'text' },
			network: { kind: 'text' },
			operatorMnemonic: { kind: 'secret' },
			backendUrl: { kind: 'text', stripTrailingSlashes: true },
			backendApiKey: { kind: 'secret' }
		}
	}
});
