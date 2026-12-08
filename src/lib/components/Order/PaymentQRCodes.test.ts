import { describe, expect, it, vi } from 'vitest';
import { render } from 'svelte/server';
import type { SerializedOrderPayment } from '$lib/types/Order';
import en from '$lib/translations/en.json';
import PaymentQRCodes from './PaymentQRCodes.svelte';

vi.mock('$app/stores', () => ({
	page: {
		subscribe(run: (value: { url: URL }) => void) {
			run({ url: new URL('https://shop.example/order/test') });
			return () => {};
		}
	}
}));

vi.mock('$lib/i18n', () => ({
	useI18n: () => ({
		t: (key: string) => (key === 'order.paymentOnItsWay' ? en.order.paymentOnItsWay : key)
	})
}));

const payment = {
	id: 'payment-id',
	method: 'polkadot-pay',
	status: 'pending',
	presentation: { kind: 'qr', qrLink: 'polkadotapp://pay/cheque' }
} satisfies Partial<SerializedOrderPayment>;

function renderPayment(overrides: Partial<SerializedOrderPayment> = {}) {
	return render(PaymentQRCodes, {
		props: { payment: { ...payment, ...overrides } as SerializedOrderPayment }
	}).body;
}

describe('order payment QR', () => {
	it('offers the QR before payment and replaces it once Polkadot Pay sees the money', () => {
		const before = renderPayment();
		expect(before).toContain('alt="QR code"');
		expect(before).toContain('href="polkadotapp://pay/cheque"');
		expect(before).not.toContain('Payment on its way');

		const inProgress = renderPayment({ awaitingConfirmation: true });
		expect(inProgress).toContain('role="status"');
		expect(inProgress).toContain('Payment on its way');
		expect(inProgress).not.toContain('alt="QR code"');
		expect(inProgress).not.toContain('href="polkadotapp://pay/cheque"');
	});

	it('keeps the Bitcoin QR visible while payment is being confirmed', () => {
		const html = renderPayment({ method: 'bitcoin', awaitingConfirmation: true });
		expect(html).toContain('alt="QR code"');
		expect(html).toContain('order.awaitingConfirmationBitcoin');
	});
});
