import { expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	ownsLock: false,
	processClosed: false,
	configuration: {} as object | false,
	start: vi.fn(),
	wait: vi.fn<() => Promise<void>>()
}));

vi.mock('../lock', () => ({
	Lock: class {
		get ownsLock() {
			return state.ownsLock;
		}
	}
}));
vi.mock('../process', () => ({
	get processClosed() {
		return state.processClosed;
	},
	beforeProcessExit: new Set()
}));
vi.mock('../runtime-config', () => ({ refreshPromise: Promise.resolve() }));
vi.mock('node:timers/promises', () => ({ setTimeout: state.wait }));
vi.mock('../sdk/pp', () => ({
	allProcessors: () => [
		{
			meta: { processor: 'polkadot-pay' },
			worker: { configuration: () => state.configuration, start: state.start }
		}
	]
}));

it('starts only with the lease and drains the worker before restarting or releasing it', async () => {
	let nextPass: (() => void) | undefined;
	state.wait.mockImplementation(() => {
		const delay = Promise.withResolvers<void>();
		nextPass = delay.resolve;
		return delay.promise;
	});
	const stop = vi.fn<() => Promise<void>>();
	const drain = Promise.withResolvers<void>();
	stop.mockImplementationOnce(() => drain.promise).mockResolvedValue(undefined);
	state.start.mockResolvedValue(stop);

	async function pass() {
		await vi.waitFor(() => expect(nextPass).toBeDefined());
		const wake = nextPass;
		nextPass = undefined;
		wake?.();
	}

	// Import after installing the delay gate because the runner starts on module load.
	await import('./payment-processor-lock');
	try {
		await pass();
		expect(state.start).not.toHaveBeenCalled();
		state.ownsLock = true;
		await pass();
		await vi.waitFor(() => expect(state.start).toHaveBeenCalledOnce());

		state.configuration = {};
		await pass();
		await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
		expect(state.start).toHaveBeenCalledOnce();
		drain.resolve();
		await vi.waitFor(() => expect(state.start).toHaveBeenCalledTimes(2));

		state.ownsLock = false;
		await pass();
		await vi.waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
		expect(state.start).toHaveBeenCalledTimes(2);
	} finally {
		state.processClosed = true;
		drain.resolve();
		nextPass?.();
	}
});
