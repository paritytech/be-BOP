import { Lock } from '../lock';
import { beforeProcessExit, processClosed } from '../process';
import { refreshPromise } from '../runtime-config';
import { setTimeout } from 'node:timers/promises';
import { allProcessors } from '../sdk/pp';
import type { PaymentProcessorDefinition } from '../sdk/pp';

const lock = new Lock('payment-processors', { beforeRelease: () => workers });
const running = new Map<string, { halt: () => void | Promise<void>; configuration: object }>();
const enabled = {};

async function stop(processor: string): Promise<void> {
	const worker = running.get(processor);
	if (!worker) {
		return;
	}
	running.delete(processor);
	try {
		await worker.halt();
	} catch (err) {
		console.error(`[payments] worker for ${processor} failed to stop`, err);
	}
}

async function start(pp: PaymentProcessorDefinition, configuration: object): Promise<void> {
	if (!pp.worker) {
		return;
	}
	try {
		const halt = await pp.worker.start();
		running.set(pp.meta.processor, { halt, configuration });
		console.log(`[payments] started the ${pp.meta.processor} worker`);
	} catch (err) {
		console.error(`[payments] worker for ${pp.meta.processor} failed to start`, err);
	}
}

/**
 * Keeps one worker per enabled processor, cluster-wide. A processor turned off in the
 * admin stops on the next pass; losing the lock stops every worker this process owns.
 */
async function maintainWorkers() {
	await refreshPromise;

	while (!processClosed) {
		if (!lock.ownsLock) {
			for (const processor of [...running.keys()]) {
				await stop(processor);
			}
			await setTimeout(5_000);
			continue;
		}

		for (const pp of allProcessors()) {
			if (processClosed || !lock.ownsLock) {
				break;
			}
			if (!pp.worker) {
				continue;
			}
			const processor = pp.meta.processor;
			const configuration = pp.worker.configuration?.() ?? (pp.isEnabled() && enabled);
			const current = running.get(processor);
			if (current && current.configuration !== configuration) {
				await stop(processor);
			}
			if (configuration && !running.has(processor) && lock.ownsLock && !processClosed) {
				await start(pp, configuration);
			}
		}

		await setTimeout(10_000);
	}

	for (const processor of [...running.keys()]) {
		await stop(processor);
	}
}

const workers = maintainWorkers();
beforeProcessExit.add(() => lock.release());
