let processClosed = false;
export const beforeProcessExit = new Set<() => Promise<void>>();
process.on('SIGINT', () => {
	processClosed = true;
});
process.once('SIGTERM', async () => {
	processClosed = true;
	// Do not leave the process running indefinitely if the worker cannot drain.
	const deadline = setTimeout(() => process.exit(1), 90_000);
	try {
		await Promise.allSettled([...beforeProcessExit].map((close) => close()));
	} finally {
		clearTimeout(deadline);
		process.exit(0);
	}
});
export { processClosed };
