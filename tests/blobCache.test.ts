import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockList = vi.hoisted(() => vi.fn());
const mockGet = vi.hoisted(() => vi.fn());
const mockPut = vi.hoisted(() => vi.fn());

vi.mock('@vercel/blob', () => ({
	list: mockList,
	get: mockGet,
	put: mockPut
}));

import {
	getLastBlobError,
	listCachedAudioKeys,
	setCachedAudio
} from '../src/lib/server/cache/blobCache';

describe('blobCache.listCachedAudioKeys', () => {
	beforeEach(() => {
		mockList.mockReset();
		mockGet.mockReset();
		mockPut.mockReset();
		process.env.BLOB_READ_WRITE_TOKEN = 'test-blob-token';
	});

	afterEach(() => {
		delete process.env.BLOB_READ_WRITE_TOKEN;
	});

	it('paginates through @vercel/blob list() using hasMore and cursor', async () => {
		mockList
			.mockResolvedValueOnce({
				blobs: [
					{ pathname: 'tts/v3/wcrn/1926-07-19/seg-01.mp3' },
					{ pathname: 'tts/v3/wcrn/1926-07-19/seg-02.mp3' }
				],
				hasMore: true,
				cursor: 'cursor-page-2'
			})
			.mockResolvedValueOnce({
				blobs: [{ pathname: 'tts/v3/wcrn/1926-07-19/seg-03.mp3' }],
				hasMore: false,
				cursor: undefined
			});

		const keys = await listCachedAudioKeys('tts/v3/wcrn/1926-07-19/');

		expect(mockList).toHaveBeenCalledTimes(2);
		expect(mockList).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({
				prefix: 'tts/v3/wcrn/1926-07-19/',
				cursor: undefined,
				token: 'test-blob-token'
			})
		);
		expect(mockList).toHaveBeenNthCalledWith(
			2,
			expect.objectContaining({
				prefix: 'tts/v3/wcrn/1926-07-19/',
				cursor: 'cursor-page-2',
				token: 'test-blob-token'
			})
		);
		expect([...keys].sort()).toEqual([
			'tts/v3/wcrn/1926-07-19/seg-01.mp3',
			'tts/v3/wcrn/1926-07-19/seg-02.mp3',
			'tts/v3/wcrn/1926-07-19/seg-03.mp3'
		]);
	});

	it('merges matching keys from memoryBinaryCache and ignores other prefixes', async () => {
		mockPut.mockResolvedValue({});
		await setCachedAudio('tts/v3/wgn/1926-07-20/seg-mem.mp3', new Uint8Array([1, 2, 3]));
		await setCachedAudio('tts/v3/wcrn/1926-07-20/seg-other.mp3', new Uint8Array([4, 5, 6]));

		mockList.mockResolvedValueOnce({
			blobs: [{ pathname: 'tts/v3/wgn/1926-07-20/seg-blob.mp3' }],
			hasMore: false
		});

		const keys = await listCachedAudioKeys('tts/v3/wgn/1926-07-20/');

		expect(keys.has('tts/v3/wgn/1926-07-20/seg-mem.mp3')).toBe(true);
		expect(keys.has('tts/v3/wgn/1926-07-20/seg-blob.mp3')).toBe(true);
		expect(keys.has('tts/v3/wcrn/1926-07-20/seg-other.mp3')).toBe(false);
	});

	it('returns only matching memory keys without calling list() when BLOB_READ_WRITE_TOKEN is unset', async () => {
		delete process.env.BLOB_READ_WRITE_TOKEN;
		await setCachedAudio('tts/v3/2lo/1926-07-21/seg-local.mp3', new Uint8Array([9]));

		const keys = await listCachedAudioKeys('tts/v3/2lo/1926-07-21/');

		expect(mockList).not.toHaveBeenCalled();
		expect(keys.has('tts/v3/2lo/1926-07-21/seg-local.mp3')).toBe(true);
	});

	it('records list() errors in lastBlobError without throwing', async () => {
		mockList.mockRejectedValueOnce(new Error('Blob list rate limited'));

		const keys = await listCachedAudioKeys('tts/v3/wcrn/1926-07-22/');

		expect(keys).toBeInstanceOf(Set);
		expect(getLastBlobError()).toContain('Blob list rate limited');
	});
});
