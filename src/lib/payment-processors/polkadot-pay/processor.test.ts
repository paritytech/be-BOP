import { createServer, type IncomingHttpHeaders } from 'node:http';
import { once } from 'node:events';
import { ObjectId } from 'mongodb';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runtimeConfig } from '$lib/server/runtime-config';
import { serializePresentation } from '$lib/server/sdk/pp';
import type { OrderPayment, Price } from '$lib/types/Order';
import processor from './processor.server';

vi.mock('$lib/server/runtime-config', () => ({
	runtimeConfig: { polkadotPay: {} }
}));

const NOW = new Date('2030-01-01T12:00:00.000Z');
const EXPIRES_AT = new Date('2030-01-01T12:05:00.000Z');
const ID = 'pay01K80DY3M0V3G6SXDFM2V6MZMV';
const OTHER_ID = 'pay01K80DY3M0V3G6SXDFM2V6MZMW';
const PAYMENT_ID = '507f191e810c19729de860ea';
const API_KEY = 'test-merchant-key';
const PUBLIC_KEY = Buffer.alloc(32, 1).toString('base64url');
const CHEQUE_URI = `polkadotapp://pay/cheque?id=${ID}&amount=12.50&key=${PUBLIC_KEY}`;
const PRICE = { currency: 'USD', amount: 12.5 } satisfies Price;

const requestParams = {
	orderId: 'private-order-id',
	orderNumber: 999,
	paymentId: PAYMENT_ID,
	toPay: PRICE,
	expiresAt: EXPIRES_AT
};
const pending = { id: ID, object: 'payment', amount: '12.50', currency: 'CASH', status: 'pending' };
const created = {
	...pending,
	qr: { deeplink: CHEQUE_URI },
	expires_at: '2030-01-01T12:04:58.000Z'
};
const settled = { ...pending, status: 'settled', paid: { amount: '12.50' } };
const payment = {
	_id: new ObjectId(PAYMENT_ID),
	status: 'pending',
	method: 'polkadot-pay',
	price: PRICE,
	currencySnapshot: { main: { price: PRICE }, priceReference: { price: PRICE } },
	checkoutId: ID
} satisfies OrderPayment;

let responseStatus: number;
let responseBody: unknown;
let backendUrl: string;
const requests: Array<{
	method: string | undefined;
	path: string | undefined;
	headers: IncomingHttpHeaders;
	body: unknown;
}> = [];
const server = createServer((request, response) => {
	let body = '';
	request.setEncoding('utf8');
	request.on('data', (chunk) => (body += chunk));
	request.on('end', () => {
		requests.push({
			method: request.method,
			path: request.url,
			headers: request.headers,
			body: body ? JSON.parse(body) : undefined
		});
		response.writeHead(responseStatus, { 'Content-Type': 'application/json' });
		response.end(JSON.stringify(responseBody));
	});
});

beforeAll(async () => {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (!address || typeof address === 'string') {
		throw new Error('No test HTTP port');
	}
	backendUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
	if (!server.listening) {
		return;
	}
	const closed = once(server, 'close');
	server.close();
	server.closeAllConnections();
	await closed;
});

beforeEach(() => {
	vi.setSystemTime(NOW);
	requests.length = 0;
	responseStatus = 200;
	responseBody = pending;
	runtimeConfig.polkadotPay = {
		mode: 'payment-server',
		network: '',
		operatorMnemonic: '',
		backendUrl,
		backendApiKey: API_KEY
	};
});

afterEach(() => vi.useRealTimers());

describe('Polkadot Pay', () => {
	it('sets an explicit expiry when the admin connection check supplies no store deadline', async () => {
		responseStatus = 201;
		responseBody = created;
		const paymentId = `be-bop-connection-test-${NOW.getTime()}`;
		await processor.createPayment({ ...requestParams, paymentId, expiresAt: undefined });
		expect(requests[0]?.headers['idempotency-key']).toBe(paymentId);
		expect(requests[0]?.body).toEqual({ amount: '12.50', currency: 'CASH', expires_in: 900 });
	});

	it('creates a CASH request with an opaque idempotency key and exposes the same cheque for QR and tap', async () => {
		responseStatus = 201;
		responseBody = created;
		runtimeConfig.polkadotPay = { ...runtimeConfig.polkadotPay, backendUrl: `${backendUrl}/` };
		const result = await processor.createPayment(requestParams);

		expect(requests).toEqual([
			{
				method: 'POST',
				path: '/v1/payments',
				headers: expect.objectContaining({
					authorization: `Bearer ${API_KEY}`,
					'idempotency-key': PAYMENT_ID,
					'content-type': 'application/json'
				}),
				body: { amount: '12.50', currency: 'CASH', expires_in: 297 }
			}
		]);
		expect(result).toEqual({ processor: 'polkadot-pay', checkoutId: ID, address: CHEQUE_URI });
		expect(serializePresentation(processor, { ...payment, ...result })).toEqual({
			kind: 'qr',
			qrLink: CHEQUE_URI
		});
	});

	it('does not round away legitimate cents when quoting', async () => {
		const deeplink = CHEQUE_URI.replace('12.50', '0.29');
		responseStatus = 201;
		responseBody = { ...created, amount: '0.29', qr: { deeplink } };
		const result = await processor.createPayment({
			...requestParams,
			toPay: { ...PRICE, amount: 0.29 }
		});
		expect(requests[0]?.body).toEqual({ amount: '0.29', currency: 'CASH', expires_in: 297 });
		expect(result.address).toBe(deeplink);
	});

	it.each([0, 0.001, 12.501, 10_000.01, Number.NaN])(
		'does not create a request for $%s',
		async (amount) => {
			await expect(
				processor.createPayment({ ...requestParams, toPay: { ...PRICE, amount } })
			).rejects.toThrow();
			expect(requests).toEqual([]);
		}
	);

	it('does not extend checkout to satisfy the 60-second minimum', async () => {
		await expect(
			processor.createPayment({ ...requestParams, expiresAt: new Date(NOW.getTime() + 59_000) })
		).rejects.toThrow();
		expect(requests).toEqual([]);
	});

	it.each([
		{ ...created, amount: '12.49' },
		{ ...created, id: '../a-different-payment' },
		{ ...created, expires_at: '2030-01-01T12:05:01.000Z' }
	])('does not expose a checkout if the backend changed its terms', async (body) => {
		responseStatus = 201;
		responseBody = body;
		await expect(processor.createPayment(requestParams)).rejects.toThrow();
	});

	it.each([
		CHEQUE_URI.replace('polkadotapp:', 'https:'),
		CHEQUE_URI.replace('/cheque', '/profile'),
		CHEQUE_URI.replace(ID, OTHER_ID),
		CHEQUE_URI.replace('12.50', '12.49'),
		`${CHEQUE_URI}&amount=12.49`,
		CHEQUE_URI.replace(`&key=${PUBLIC_KEY}`, '')
	])('does not expose the malformed payment link %s', async (deeplink) => {
		responseStatus = 201;
		responseBody = { ...created, qr: { deeplink } };
		await expect(processor.createPayment(requestParams)).rejects.toThrow();
	});

	it('keeps a checkout pending without progress until money is observed', async () => {
		responseBody = pending;
		await expect(processor.checkPayment(payment)).resolves.toEqual({ status: 'pending' });
	});

	it.each([
		['received', 'on-its-way'],
		['settling', 'on-its-way'],
		['confirming', 'almost-done']
	])('reports a %s request without fulfilling it', async (status, reason) => {
		responseBody = { ...pending, status };
		await expect(processor.checkPayment(payment)).resolves.toEqual({
			status: 'pending',
			provisional: { received: PRICE, reason }
		});
	});

	it.each(['expired', 'canceled', 'failed'])('preserves a remote %s result', async (status) => {
		responseBody = { ...pending, status };
		await expect(processor.checkPayment(payment)).resolves.toEqual({ status });
	});

	it('fulfills only an authenticated, exactly settled checkout', async () => {
		responseBody = { ...settled, paid: { amount: '12.5' } };
		await expect(processor.checkPayment(payment)).resolves.toEqual({
			status: 'paid',
			received: PRICE
		});
		expect(requests).toEqual([
			{
				method: 'GET',
				path: `/v1/payments/${ID}`,
				headers: expect.objectContaining({ authorization: `Bearer ${API_KEY}` }),
				body: undefined
			}
		]);
	});

	it.each([
		{ ...settled, paid: { amount: '12.49' } },
		{ ...settled, paid: { amount: '12.51' } },
		{ ...settled, paid: null },
		{ ...settled, id: OTHER_ID },
		{ ...settled, amount: '12.51' },
		{ ...settled, currency: 'USD' }
	])('refuses a purported settlement when the receipt does not match', async (body) => {
		responseBody = body;
		await expect(processor.checkPayment(payment)).rejects.toThrow();
	});

	it('does not treat an HTTP failure as payment evidence', async () => {
		responseStatus = 503;
		responseBody = settled;
		await expect(processor.checkPayment(payment)).rejects.toThrow();
	});

	it.each([
		'file:///tmp/coinage',
		'http://example.org',
		'https://secret@example.org',
		'https://example.org/?query'
	])('rejects unsafe backend URL %s', (url) => {
		expect(
			processor.configSchema.safeParse({
				mode: 'payment-server',
				backendUrl: url,
				backendApiKey: API_KEY
			}).success
		).toBe(false);
	});

	it.each(['', '  ', 'two words', 'key\nvalue'])('rejects an invalid server key %j', (key) => {
		expect(
			processor.configSchema.safeParse({ mode: 'payment-server', backendUrl, backendApiKey: key })
				.success
		).toBe(false);
	});

	it('normalizes the server URL and key', () => {
		expect(
			processor.configSchema.safeParse({
				mode: 'payment-server',
				backendUrl: `${backendUrl}/`,
				backendApiKey: ` ${API_KEY} `
			})
		).toMatchObject({ success: true, data: { backendUrl, backendApiKey: API_KEY } });
	});

	it('keeps previously saved Payment server settings active until the next explicit save', () => {
		runtimeConfig.polkadotPay = { ...runtimeConfig.polkadotPay, mode: '' };
		expect(processor.isEnabled()).toBe(true);
		expect(processor.worker.configuration()).toBe(false);
		expect(processor.configSchema.safeParse({ backendUrl, backendApiKey: API_KEY }).success).toBe(
			false
		);
	});
});
