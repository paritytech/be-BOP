import { createMongoStore } from '@parity/polkadot-pay-store-mongodb';
import type { PaymentStatus } from '@parity/polkadot-pay-engine';
import { ObjectId } from 'mongodb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '$lib/server/database';
import { runtimeConfig } from '$lib/server/runtime-config';
import type { CheckPaymentResult } from '$lib/server/sdk/pp';
import { BUILT_IN_NETWORK } from './declaration';
import processor from './processor.server';

const network = vi.hoisted(() => ({
	statements: { start: vi.fn(), stop: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() },
	closeChain: vi.fn(async () => undefined)
}));
vi.mock('$env/dynamic/private', async (importOriginal) => {
	const original = await importOriginal<{ env: Record<string, string | undefined> }>();
	return {
		env: {
			...original.env,
			get POLKADOT_PAY_MASTER_KEY() {
				return process.env.POLKADOT_PAY_MASTER_KEY;
			}
		}
	};
});
vi.mock('@parity/polkadot-pay-engine', async (importOriginal) => ({
	...(await importOriginal<typeof import('@parity/polkadot-pay-engine')>()),
	createWsStatementSource: () => network.statements,
	createSettlementChain: () => ({ close: network.closeChain })
}));
vi.mock('$lib/server/runtime-config', () => ({
	runtimeConfig: { polkadotPay: {}, brandName: 'Test shop' }
}));

const masterKey = '01'.repeat(32); // Deliberately public fixture key and phrase.
const config = {
	mode: 'built-in',
	network: BUILT_IN_NETWORK,
	operatorMnemonic:
		'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
	backendUrl: '',
	backendApiKey: ''
};
const price = { currency: 'USD', amount: 1 } as const;
let paymentId: string;
let stop: (() => Promise<void>) | undefined;
const createdIds = new Set<string>();

async function create() {
	const payment = await processor.createPayment({
		orderId: 'test-order',
		orderNumber: 1,
		paymentId,
		toPay: price
	});
	if (!payment.checkoutId) {
		throw new Error('Built-in checkout did not return its payment ID');
	}
	createdIds.add(payment.checkoutId);
	return { ...payment, checkoutId: payment.checkoutId };
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubEnv('POLKADOT_PAY_MASTER_KEY', masterKey);
	runtimeConfig.polkadotPay = { ...config };
	paymentId = new ObjectId().toHexString();
});

afterEach(async () => {
	await stop?.();
	stop = undefined;
	if (createdIds.size) {
		await db
			.collection<{ _id: string }>('polkadot_pay_payments')
			.deleteMany({ _id: { $in: [...createdIds] } });
		createdIds.clear();
	}
	vi.unstubAllEnvs();
});

describe('Built-in Polkadot Pay', () => {
	it.each(['', 'not-a-key', '00'.repeat(31)])('requires a valid deployment key, not %j', (key) => {
		vi.stubEnv('POLKADOT_PAY_MASTER_KEY', key);
		expect(processor.configSchema.safeParse(config).success).toBe(false);
		expect(processor.worker.configuration()).toBe(false);
	});

	it('validates the mode-specific settings and declares the phrase secret', () => {
		const schema = processor.configSchema;
		expect(schema.parse(config)).toEqual(config);
		expect(schema.safeParse({ ...config, network: 'polkadot' }).success).toBe(false);
		expect(schema.safeParse({ ...config, operatorMnemonic: 'not a phrase' }).success).toBe(false);
		expect(schema.safeParse({ ...config, backendUrl: 'https://example.com' }).success).toBe(false);
		expect(processor.secretConfigFields).toContain('operatorMnemonic');
	});

	it('uses one durable request for retries and resumes listening after the worker restarts', async () => {
		expect(processor.acceptsNewPayments()).toBe(false);
		await expect(create()).rejects.toThrow('Built-in payments are unavailable here');
		stop = await processor.worker.start();
		const [first, retry] = await Promise.all([create(), create()]);
		expect(retry).toEqual(first);
		const store = createMongoStore(db);
		const record = await store.get(first.checkoutId);
		expect(record?.deeplink).toBe(first.address);
		expect(network.statements.subscribe).toHaveBeenCalledTimes(1);
		const topic = record?.topicHex;
		await stop();
		stop = undefined;
		expect(network.statements.stop).toHaveBeenCalledOnce();
		expect(network.closeChain).toHaveBeenCalledOnce();
		await expect(create()).rejects.toThrow('Built-in payments are unavailable here');

		stop = await processor.worker.start();
		await expect(create()).resolves.toEqual(first);
		expect(network.statements.subscribe).toHaveBeenCalledTimes(2);
		expect(network.statements.subscribe).toHaveBeenLastCalledWith(topic, expect.any(Function));
	});

	it('maps durable engine states without fulfilling before settlement', async () => {
		stop = await processor.worker.start();
		const { checkoutId } = await create();
		const store = createMongoStore(db);
		const payment = { checkoutId, price };
		const cases = [
			['pending', { status: 'pending' }],
			['received', { status: 'pending', provisional: { received: price, reason: 'on-its-way' } }],
			['settling', { status: 'pending', provisional: { received: price, reason: 'on-its-way' } }],
			[
				'confirming',
				{ status: 'pending', provisional: { received: price, reason: 'almost-done' } }
			],
			['expired', { status: 'expired' }],
			['canceled', { status: 'canceled' }],
			['failed', { status: 'failed' }],
			['settled', { status: 'paid', received: price }]
		] as const satisfies ReadonlyArray<readonly [PaymentStatus, CheckPaymentResult]>;
		for (const [status, expected] of cases) {
			const record = await store.get(checkoutId);
			if (!record) {
				throw new Error('Missing staged payment');
			}
			await store.replaceIfVersion({ ...record, status, paidAmount: '1.00' }, record.version);
			await expect(processor.checkPayment(payment)).resolves.toEqual(expected);
		}
		const settled = await store.get(checkoutId);
		if (!settled) {
			throw new Error('Missing settled payment');
		}
		await store.replaceIfVersion({ ...settled, paidAmount: '0.99' }, settled.version);
		await expect(processor.checkPayment(payment)).rejects.toThrow('different amount');
	});
});
