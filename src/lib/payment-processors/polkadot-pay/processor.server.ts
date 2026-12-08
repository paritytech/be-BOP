import { env } from '$env/dynamic/private';
import {
	createPaymentEngine,
	createSecretBox,
	createSettlementChain,
	createWsStatementSource,
	deriveSettlementAddress,
	PEOPLE_NETWORKS,
	type PaymentEngine,
	type PaymentStatus
} from '@parity/polkadot-pay-engine';
import { createMongoStore, ensureIndexes } from '@parity/polkadot-pay-store-mongodb';
import { db } from '$lib/server/database';
import { z } from 'zod';
import { runtimeConfig } from '$lib/server/runtime-config';
import {
	definePaymentProcessor,
	type CheckPaymentResult,
	type CreatePaymentResult
} from '$lib/server/sdk/pp';
import type { OrderPayment, Price } from '$lib/types/Order';
import declaration, { BUILT_IN_NETWORK } from './declaration';

const REQUEST_TIMEOUT_MS = 3_000;
const MIN_EXPIRY_SECONDS = 60;
const MAX_EXPIRY_SECONDS = 86_400;
const DEFAULT_EXPIRY_SECONDS = 900;
const MAX_AMOUNT = 10_000;
const CHEQUE_URI = 'polkadotapp://pay/cheque';
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

const serverUrl = z
	.string()
	.trim()
	.url('Enter the payment server URL.')
	.transform((value) => new URL(value))
	.refine(
		(url) =>
			(url.protocol === 'https:' ||
				(url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname))) &&
			!url.username &&
			!url.password &&
			!/[?#]/.test(url.href),
		'Use an HTTPS server URL without credentials, a query or a fragment. HTTP is supported for local testing.'
	)
	.transform((url) => url.href.replace(/\/+$/, ''));

const inactive = z
	.string()
	.trim()
	.max(0, 'Use settings for only the selected payment mode.')
	.default('');
const operatorPhrase = z
	.string()
	.trim()
	.transform((phrase) => phrase.replace(/\s+/g, ' '))
	.refine((phrase) => {
		try {
			deriveSettlementAddress(phrase, '');
			return true;
		} catch {
			return false;
		}
	}, 'Enter a valid operator recovery phrase.');

const modeSchema = z.discriminatedUnion(
	'mode',
	[
		z.object({
			mode: z.literal('built-in'),
			network: z.literal(BUILT_IN_NETWORK, {
				errorMap: () => ({ message: 'Select an available payment network.' })
			}),
			operatorMnemonic: operatorPhrase,
			backendUrl: inactive,
			backendApiKey: inactive
		}),
		z.object({
			mode: z.literal('payment-server'),
			network: inactive,
			operatorMnemonic: inactive,
			backendUrl: serverUrl,
			backendApiKey: z
				.string()
				.trim()
				.regex(/^[!-~]+$/, 'Enter the payment server key.')
		})
	],
	{
		errorMap: (issue, ctx) => ({
			message:
				issue.code === 'invalid_union_discriminator'
					? 'Choose either Built-in or Payment server.'
					: ctx.defaultError
		})
	}
);

const MASTER_KEY_ERROR =
	'Set POLKADOT_PAY_MASTER_KEY on the be-BOP server before using Built-in payments.';
const masterKeyPattern = /^[0-9a-f]{64}$/i;
const configSchema = modeSchema.superRefine(({ mode }, ctx) => {
	if (mode === 'built-in' && !masterKeyPattern.test(env.POLKADOT_PAY_MASTER_KEY ?? '')) {
		ctx.addIssue({ code: 'custom', message: MASTER_KEY_ERROR });
	}
});

type Config = z.output<typeof configSchema>;
type ServerConfig = Extract<Config, { mode: 'payment-server' }>;
type BuiltInConfig = Extract<Config, { mode: 'built-in' }>;
let configSource: unknown;
let parsedConfig: z.SafeParseReturnType<unknown, Config> | undefined;

function configuredMode() {
	const source = runtimeConfig.polkadotPay;
	if (source !== configSource) {
		configSource = source;
		// Existing Payment server installations predate the mode field; new saves require it.
		parsedConfig = configSchema.safeParse(
			!source.mode && source.backendUrl ? { ...source, mode: 'payment-server' } : source
		);
	}
	return (parsedConfig ??= configSchema.safeParse(source));
}

function getConfig(): Config {
	const parsed = configuredMode();
	if (!parsed.success) {
		throw parsed.error;
	}
	return parsed.data;
}

function requirePaymentAmount(
	checked: { id: string; amount: number },
	checkoutId: string,
	expected: number
) {
	if (checked.id !== checkoutId || checked.amount !== expected) {
		throw new Error('Polkadot Pay returned a different checkout ID or amount');
	}
}

const paymentIdSchema = z.string().regex(/^[a-zA-Z0-9]{1,128}$/);
const cashMinorUnits = z
	.string()
	.regex(/^\d{1,5}(?:\.\d{1,2})?$/)
	.transform((amount) => {
		const [whole, fraction = ''] = amount.split('.');
		return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
	})
	.pipe(
		z
			.number()
			.min(1)
			.max(MAX_AMOUNT * 100)
	);

const paymentSchema = z.object({
	id: paymentIdSchema,
	object: z.literal('payment'),
	amount: cashMinorUnits,
	currency: z.literal('CASH'),
	status: z.enum([
		'pending',
		'received',
		'settling',
		'confirming',
		'settled',
		'expired',
		'canceled',
		'failed'
	])
});
const createdPaymentSchema = paymentSchema.extend({
	status: z.literal('pending'),
	qr: z.object({ deeplink: z.string() }),
	expires_at: z.string().datetime()
});
const paidPaymentSchema = z.object({ paid: z.object({ amount: cashMinorUnits }) });

type PaymentRequest =
	| { kind: 'create'; paymentId: string; amount: string; expiresIn: number }
	| { kind: 'check'; checkoutId: string };

function quoteMinorUnits({ amount, currency }: Price): number {
	const minorUnits = Math.round(amount * 100);
	if (
		currency !== 'USD' ||
		minorUnits < 1 ||
		minorUnits > MAX_AMOUNT * 100 ||
		minorUnits / 100 !== amount
	) {
		throw new Error('Polkadot Pay requires a USD amount from 0.01 to 10000.00 in whole cents');
	}
	return minorUnits;
}

function expirySeconds(now: number, deadline: number | undefined): number {
	if (deadline === undefined) {
		return DEFAULT_EXPIRY_SECONDS;
	}
	// The server counts from receipt. Leave room for the request to reach it before the store deadline.
	const remaining = Math.floor((deadline - now - REQUEST_TIMEOUT_MS) / 1000);
	if (!Number.isFinite(remaining) || remaining < MIN_EXPIRY_SECONDS) {
		throw new Error('The Polkadot Pay request cannot expire within the remaining checkout time');
	}
	return Math.min(remaining, MAX_EXPIRY_SECONDS);
}

function chequeLink({ link, id, amount }: { link: string; id: string; amount: string }): string {
	if (!link.startsWith(`${CHEQUE_URI}?`) || link.includes('#')) {
		throw new Error('Polkadot Pay returned an invalid payment link');
	}
	const query = new URLSearchParams(link.slice(CHEQUE_URI.length + 1));
	if (
		query.size !== (query.has('name') ? 4 : 3) ||
		query.get('id') !== id ||
		query.get('amount') !== amount ||
		!/^[A-Za-z0-9_-]{43}$/.test(query.get('key') ?? '')
	) {
		throw new Error('Polkadot Pay returned an invalid payment link');
	}
	return `${CHEQUE_URI}?${query.toString()}`;
}

async function requestPayment(
	{ backendUrl, backendApiKey }: ServerConfig,
	request: PaymentRequest
): Promise<unknown> {
	const url = `${backendUrl}/v1/payments`;
	const headers = { Authorization: `Bearer ${backendApiKey}` };
	const options = {
		redirect: 'error',
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	} satisfies RequestInit;
	const response =
		request.kind === 'create'
			? await fetch(url, {
					...options,
					method: 'POST',
					headers: {
						...headers,
						'Content-Type': 'application/json',
						'Idempotency-Key': request.paymentId
					},
					body: JSON.stringify({
						amount: request.amount,
						currency: 'CASH',
						expires_in: request.expiresIn
					})
			  })
			: await fetch(`${url}/${request.checkoutId}`, { ...options, headers });
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`Polkadot Pay returned HTTP ${response.status}`);
	}
	return response.json();
}

let builtIn:
	| { config: BuiltInConfig; engine: PaymentEngine; creating: Set<Promise<unknown>> }
	| undefined;

function localWorker(config: BuiltInConfig) {
	if (!builtIn || builtIn.config !== config) {
		throw new Error('Built-in payments are unavailable here. Try another payment method.');
	}
	return builtIn;
}

async function startBuiltInWorker() {
	const config = getConfig();
	if (config.mode !== 'built-in' || builtIn) {
		throw new Error('Cannot start the Built-in payment worker.');
	}
	const masterKey = env.POLKADOT_PAY_MASTER_KEY;
	if (!masterKey || !masterKeyPattern.test(masterKey)) {
		throw new Error(MASTER_KEY_ERROR);
	}
	const { peopleRpcUrl, coinMaximumAge } = PEOPLE_NETWORKS[config.network];
	await ensureIndexes(db);
	const chain = createSettlementChain({
		rpcUrl: peopleRpcUrl,
		mnemonic: config.operatorMnemonic,
		accountPath: '',
		coinMaximumAge
	});
	const engine = createPaymentEngine({
		network: config.network,
		store: createMongoStore(db),
		secrets: createSecretBox(Buffer.from(masterKey, 'hex')),
		statements: createWsStatementSource({ url: peopleRpcUrl }),
		chain
	});
	const unsubscribe = engine.onEvent(({ type, payment, at }) => {
		console.info('[payments] Polkadot Pay', type, payment.id, new Date(at).toISOString());
	});
	const worker = { config, engine, creating: new Set<Promise<unknown>>() };
	const stop = async () => {
		builtIn = undefined;
		await Promise.allSettled(worker.creating);
		try {
			await engine.stop();
		} finally {
			unsubscribe();
			await chain.close();
		}
	};
	try {
		await engine.start();
		builtIn = worker;
	} catch (err) {
		await stop();
		throw err;
	}
	return stop;
}

function paymentResult(
	status: PaymentStatus,
	paid: number | null,
	expected: number,
	price: Price
): CheckPaymentResult {
	switch (status) {
		case 'pending':
			return { status: 'pending' };
		case 'received':
		case 'settling':
		case 'confirming':
			return {
				status: 'pending',
				provisional: {
					received: price,
					reason: status === 'confirming' ? 'almost-done' : 'on-its-way'
				}
			};
		case 'expired':
		case 'canceled':
		case 'failed':
			return { status };
		case 'settled':
			if (paid !== expected) {
				throw new Error('Polkadot Pay settled a different amount than the checkout requires');
			}
			return { status: 'paid', received: { amount: paid / 100, currency: 'USD' } };
	}
}

export default definePaymentProcessor(declaration, {
	configSchema,
	isEnabled: () => configuredMode().success,
	acceptsNewPayments: () => {
		const config = configuredMode();
		return (
			config.success && (config.data.mode === 'payment-server' || builtIn?.config === config.data)
		);
	},
	worker: {
		configuration: () => {
			const config = configuredMode();
			return config.success && config.data.mode === 'built-in' && config.data;
		},
		start: startBuiltInWorker
	},
	settlementCurrency: () => 'USD',
	presentation: {
		kind: 'qr',
		qrLink: (payment) => payment.address ?? ''
	},

	async createPayment({ toPay, paymentId, expiresAt }): Promise<CreatePaymentResult> {
		const expected = quoteMinorUnits(toPay);
		const amount = (expected / 100).toFixed(2);
		const deadline = expiresAt?.getTime();
		const expiresIn = expirySeconds(Date.now(), deadline);
		const config = getConfig();
		let id: string;
		let link: string;
		let expires: number;
		if (config.mode === 'built-in') {
			const worker = localWorker(config);
			const creating = worker.engine.createPayment({
				amount,
				expiresInSeconds: expiresIn,
				idempotentId: paymentId,
				displayName: runtimeConfig.brandName
			});
			worker.creating.add(creating);
			try {
				const created = await creating;
				if (created.status !== 'pending' || cashMinorUnits.parse(created.amount) !== expected) {
					throw new Error('Polkadot Pay did not return a pending request for the checkout amount');
				}
				({ id, deeplink: link, expiresAt: expires } = created);
			} finally {
				worker.creating.delete(creating);
			}
		} else {
			const created = createdPaymentSchema.parse(
				await requestPayment(config, { kind: 'create', paymentId, amount, expiresIn })
			);
			if (created.amount !== expected) {
				throw new Error('Polkadot Pay returned a different checkout amount');
			}
			({
				id,
				qr: { deeplink: link }
			} = created);
			expires = Date.parse(created.expires_at);
		}
		if (expires <= Date.now() || (deadline !== undefined && expires > deadline)) {
			throw new Error('Polkadot Pay returned a request outside the checkout deadline');
		}
		return {
			processor: 'polkadot-pay',
			checkoutId: id,
			address: chequeLink({ link, id, amount })
		};
	},

	async checkPayment(
		payment: Pick<OrderPayment, 'checkoutId' | 'price'>
	): Promise<CheckPaymentResult> {
		const checkoutId = paymentIdSchema.parse(payment.checkoutId);
		const expected = quoteMinorUnits(payment.price);
		const config = getConfig();
		if (config.mode === 'built-in') {
			const checked = await localWorker(config).engine.getPayment(checkoutId);
			if (!checked) {
				throw new Error('Polkadot Pay request not found');
			}
			requirePaymentAmount(
				{ id: checked.id, amount: cashMinorUnits.parse(checked.amount) },
				checkoutId,
				expected
			);
			return paymentResult(
				checked.status,
				checked.status === 'settled' ? cashMinorUnits.parse(checked.paidAmount) : null,
				expected,
				payment.price
			);
		}
		const response = await requestPayment(config, { kind: 'check', checkoutId });
		const checked = paymentSchema.parse(response);
		requirePaymentAmount(checked, checkoutId, expected);
		return paymentResult(
			checked.status,
			checked.status === 'settled' ? paidPaymentSchema.parse(response).paid.amount : null,
			expected,
			payment.price
		);
	}
});
