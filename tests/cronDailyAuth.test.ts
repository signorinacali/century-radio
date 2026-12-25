import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
	mockEnv,
	mockPrewarmTtsForStations,
	mockGetOrCreateBroadcastDay,
	mockGetLastBlobError,
	mockFlushPendingBlobWrites
} = vi.hoisted(() => ({
	mockEnv: {} as Record<string, string | undefined>,
	mockPrewarmTtsForStations: vi.fn(),
	mockGetOrCreateBroadcastDay: vi.fn(),
	mockGetLastBlobError: vi.fn(),
	mockFlushPendingBlobWrites: vi.fn()
}));

vi.mock('$env/dynamic/private', () => ({
	env: mockEnv
}));

vi.mock('$lib/server/tts/prewarm', () => ({
	prewarmTtsForStations: mockPrewarmTtsForStations
}));

vi.mock('$lib/server/broadcastService', () => ({
	getOrCreateBroadcastDay: mockGetOrCreateBroadcastDay
}));

vi.mock('$lib/server/cache/blobCache', () => ({
	flushPendingBlobWrites: mockFlushPendingBlobWrites,
	getLastBlobError: mockGetLastBlobError
}));

import { GET } from '../src/routes/api/cron/daily/+server';

function makeEvent(authorization?: string, query = '') {
	const headers = new Headers();
	if (authorization !== undefined) {
		headers.set('authorization', authorization);
	}
	const url = new URL(`https://example.com/api/cron/daily${query}`);
	const request = new Request(url, { method: 'GET', headers });
	return { request, url } as unknown as Parameters<typeof GET>[0];
}

describe('GET /api/cron/daily authentication', () => {
	beforeEach(() => {
		delete mockEnv.CRON_SECRET;
		mockPrewarmTtsForStations.mockReset();
		mockGetOrCreateBroadcastDay.mockReset();
		mockGetLastBlobError.mockReset();
		mockFlushPendingBlobWrites.mockReset();
		mockFlushPendingBlobWrites.mockResolvedValue(undefined);

		mockPrewarmTtsForStations.mockResolvedValue({
			'wcrn:1926-07-19': {
				ok: true,
				synthesized: 1,
				cached: 2,
				failed: 0,
				incomplete: false
			}
		});
		mockGetOrCreateBroadcastDay.mockImplementation(async (date: string, station: string) => ({
			id: date,
			stationId: station
		}));
		mockGetLastBlobError.mockReturnValue(null);
	});

	it('returns 500 and skips downstream work when CRON_SECRET is unset', async () => {
		const res = await GET(makeEvent('Bearer some-secret'));
		expect(res.status).toBe(500);
		await expect(res.json()).resolves.toEqual({ error: 'Server configuration error' });
		expect(mockPrewarmTtsForStations).not.toHaveBeenCalled();
		expect(mockGetOrCreateBroadcastDay).not.toHaveBeenCalled();
	});

	it('returns 500 and skips downstream work when CRON_SECRET is empty or whitespace-only', async () => {
		for (const value of ['', '   ', '\t\n  ']) {
			mockEnv.CRON_SECRET = value;
			const res = await GET(makeEvent('Bearer anything'));
			expect(res.status).toBe(500);
			await expect(res.json()).resolves.toEqual({ error: 'Server configuration error' });
		}
		expect(mockPrewarmTtsForStations).not.toHaveBeenCalled();
		expect(mockGetOrCreateBroadcastDay).not.toHaveBeenCalled();
	});

	it('returns 401 when Authorization header is missing', async () => {
		mockEnv.CRON_SECRET = 'super-secret-token';
		const res = await GET(makeEvent());
		expect(res.status).toBe(401);
		await expect(res.json()).resolves.toEqual({ error: 'Unauthorized' });
		expect(mockPrewarmTtsForStations).not.toHaveBeenCalled();
		expect(mockGetOrCreateBroadcastDay).not.toHaveBeenCalled();
	});

	it('returns 401 for malformed or non-Bearer Authorization headers', async () => {
		mockEnv.CRON_SECRET = 'super-secret-token';
		const invalidHeaders = [
			'',
			'super-secret-token',
			'Basic c3VwZXItc2VjcmV0LXRva2Vu',
			'bearer super-secret-token',
			'BEARER super-secret-token',
			'Bearer',
			'Bearer ',
			'Bearer  super-secret-token',
			'Bearer\tsuper-secret-token'
		];

		for (const header of invalidHeaders) {
			const res = await GET(makeEvent(header));
			expect(res.status).toBe(401);
			await expect(res.json()).resolves.toEqual({ error: 'Unauthorized' });
		}
		expect(mockPrewarmTtsForStations).not.toHaveBeenCalled();
		expect(mockGetOrCreateBroadcastDay).not.toHaveBeenCalled();
	});

	it('returns 401 for wrong, length-mismatched, or multi-byte UTF-8 bearer tokens', async () => {
		mockEnv.CRON_SECRET = 'super-secret-token';
		const wrongTokens = [
			'super-secret-tokeN', // same length, wrong last char
			'short', // shorter
			'super-secret-token-with-extra-suffix', // longer
			'süper-sécret-töken' // same JS length as secret, longer in UTF-8 bytes
		];

		for (const token of wrongTokens) {
			const res = await GET(makeEvent(`Bearer ${token}`));
			expect(res.status).toBe(401);
			await expect(res.json()).resolves.toEqual({ error: 'Unauthorized' });
		}
		expect(mockPrewarmTtsForStations).not.toHaveBeenCalled();
		expect(mockGetOrCreateBroadcastDay).not.toHaveBeenCalled();
	});

	it('returns 200 and executes downstream work when bearer token matches CRON_SECRET', async () => {
		mockEnv.CRON_SECRET = '  super-secret-token  ';
		const res = await GET(makeEvent('Bearer super-secret-token'));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.ok).toBe(true);
		expect(body.tts).toEqual({
			synthesized: 1,
			cached: 2,
			failed: 0,
			incomplete: false,
			reasons: []
		});
		expect(body.prewarmed).toHaveLength(6);
		expect(body.ttsDetail).toBeUndefined();
		expect(mockPrewarmTtsForStations).toHaveBeenCalledTimes(1);
		expect(mockGetOrCreateBroadcastDay).toHaveBeenCalledTimes(6);
	});

	it('supports multi-byte UTF-8 secrets and preserves ?debug output for authenticated callers', async () => {
		mockEnv.CRON_SECRET = 'crøn-sëcrét-1926';
		const res = await GET(makeEvent('Bearer crøn-sëcrét-1926', '?debug=1'));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.ok).toBe(true);
		expect(body.ttsDetail).toBeDefined();
		expect(mockPrewarmTtsForStations).toHaveBeenCalledTimes(1);
		expect(mockGetOrCreateBroadcastDay).toHaveBeenCalledTimes(6);
	});

	it('awaits flushPendingBlobWrites() with a bounded budget before reading getLastBlobError()', async () => {
		mockEnv.CRON_SECRET = 'super-secret-token';
		const callOrder: string[] = [];
		let blobError: string | null = null;

		mockPrewarmTtsForStations.mockImplementationOnce(async () => {
			callOrder.push('prewarm');
			return {
				'wcrn:1926-07-19': {
					ok: true,
					synthesized: 2,
					cached: 0,
					failed: 0,
					incomplete: false
				}
			};
		});

		mockFlushPendingBlobWrites.mockImplementationOnce(async (budgetMs?: number) => {
			callOrder.push('flush:start');
			expect(typeof budgetMs).toBe('number');
			expect(budgetMs).toBeGreaterThan(0);
			expect(budgetMs).toBeLessThanOrEqual(52000);
			await Promise.resolve();
			blobError = 'background blob put failed during flush';
			callOrder.push('flush:end');
		});

		mockGetLastBlobError.mockImplementation(() => {
			callOrder.push('getLastBlobError');
			return blobError;
		});

		const res = await GET(makeEvent('Bearer super-secret-token', '?debug=1'));
		expect(res.status).toBe(200);
		const body = await res.json();

		expect(mockFlushPendingBlobWrites).toHaveBeenCalledTimes(1);
		expect(callOrder.slice(0, 4)).toEqual(['prewarm', 'flush:start', 'flush:end', 'getLastBlobError']);
		expect(body.ttsDetail.blobErrorAfterPrewarm).toBe('background blob put failed during flush');
		expect(body.ttsDetail.lastBlobError).toBe('background blob put failed during flush');
	});
});
