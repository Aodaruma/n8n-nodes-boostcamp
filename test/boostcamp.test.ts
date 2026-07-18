import { describe, expect, it, vi } from 'vitest';
import {
	coerceCredentials,
	createBoostcampClient,
	resolveBoostcampAuthHeaders,
} from '../nodes/Boostcamp/boostcamp.api';
import {
	buildWorkoutsResult,
	normalizeTrainingHistory,
	validateDateRange,
} from '../nodes/Boostcamp/boostcamp.normalize';

function mockResponse(status: number, body: unknown) {
	return {
		ok: status >= 200 && status < 300,
		status,
		async json() {
			return body;
		},
		async text() {
			return JSON.stringify(body);
		},
	};
}

const sampleHistory = {
	'2026-06-10': [
		{
			id: 'session-1',
			name: 'Upper A',
			week: 0,
			day: 1,
			duration: 3600,
			records: [
				{
					id: 'exercise-1',
					name: 'Bench Press',
					sets: [
						{ archived_reps: 5, archived_weight: 100, target: 5, target_type: 'reps' },
						{ archived_reps: 5, archived_weight: 100, target: 5, target_type: 'reps' },
					],
				},
				{
					id: 'exercise-2',
					name: 'Pull Up',
					sets: [{ archived_reps: 8, archived_weight: 0, target: 8, target_type: 'reps' }],
				},
			],
		},
	],
};

describe('boostcamp.api', () => {
	it('returns BOOSTCAMP_AUTH_FAILED when login fails', async () => {
		const request = vi
			.fn()
			.mockResolvedValue(mockResponse(400, { error: { message: 'INVALID_LOGIN_CREDENTIALS' } }));

		const promise = createBoostcampClient(
			{
				authMode: 'emailPassword',
				email: 'user@example.com',
				password: 'wrong-password',
			},
			request as never,
		);

		await expect(promise).rejects.toBeInstanceOf(Error);
		await expect(promise).rejects.toMatchObject({ code: 'BOOSTCAMP_AUTH_FAILED' });
	});

	it('coerces credential fields', () => {
		const credentials = coerceCredentials({
			authMode: 'token',
			token: 'abc',
			apiBaseUrl: 'https://example.com/api',
		});

		expect(credentials).toEqual({
			authMode: 'token',
			email: undefined,
			password: undefined,
			token: 'abc',
			sessionCookie: undefined,
			apiBaseUrl: 'https://example.com/api',
		});
	});

	it('builds auth headers from email and password', async () => {
		const request = vi.fn().mockResolvedValue(
			mockResponse(200, {
				idToken: 'firebase-token',
			}),
		);

		const headers = await resolveBoostcampAuthHeaders(
			{
				authMode: 'emailPassword',
				email: 'user@example.com',
				password: 'correct-password',
			},
			request as never,
		);

		expect(headers.Authorization).toBe('FirebaseIdToken:firebase-token');
		expect(request).toHaveBeenCalledTimes(1);
	});

	it('builds auth headers from a static token without extra requests', async () => {
		const request = vi.fn();

		const headers = await resolveBoostcampAuthHeaders(
			{
				authMode: 'token',
				token: 'abc123',
			},
			request as never,
		);

		expect(headers.Authorization).toBe('FirebaseIdToken:abc123');
		expect(request).not.toHaveBeenCalled();
	});
	it('lists programs with Boostcamp pagination', async () => {
		const request = vi.fn().mockResolvedValue(mockResponse(200, { data: { rows: [] } }));
		const client = await createBoostcampClient(
			{ authMode: 'token', token: 'abc123' },
			request as never,
		);

		await client.listPrograms(2, 25);

		expect(request).toHaveBeenCalledWith(
			'https://newapi.boostcamp.app/api/www/programs/user_programs/list',
			expect.objectContaining({
				method: 'POST',
				body: JSON.stringify({ pagination: { current: 2, pageSize: 25 } }),
			}),
		);
	});

	it('creates programs as private drafts', async () => {
		const request = vi.fn().mockResolvedValue(mockResponse(200, { data: { id: 'program-1' } }));
		const client = await createBoostcampClient(
			{ authMode: 'token', token: 'abc123' },
			request as never,
		);

		await client.createProgram({
			title: 'API Test',
			weeks: [],
			variations: [],
		});

		const body = JSON.parse((request.mock.calls[0][1] as RequestInit).body as string);
		expect(body).toMatchObject({
			title: 'API Test',
			status: 'draft',
			publish_status: [],
			source: 'user created',
		});
		expect(body.slug).toMatch(/^[A-Za-z0-9]{6}-api-test$/u);
	});

	it('rejects attempts to publish programs', async () => {
		const request = vi.fn();
		const client = await createBoostcampClient(
			{ authMode: 'token', token: 'abc123' },
			request as never,
		);

		await expect(
			client.createProgram({
				title: 'Public Program',
				status: 'published',
				weeks: [],
				variations: [],
			}),
		).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
		expect(request).not.toHaveBeenCalled();
	});

	it('merges updates into the current program', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(mockResponse(200, { data: { id: 'program-1', title: 'Before' } }))
			.mockResolvedValueOnce(mockResponse(200, { data: { id: 'program-1', title: 'After' } }));
		const client = await createBoostcampClient(
			{ authMode: 'token', token: 'abc123' },
			request as never,
		);

		await client.updateProgram('program-1', { title: 'After' });

		expect(request).toHaveBeenNthCalledWith(
			1,
			'https://newapi.boostcamp.app/api/www/programs/user_program/share_detail',
			expect.objectContaining({ body: JSON.stringify({ program_id: 'program-1' }) }),
		);
		const body = JSON.parse((request.mock.calls[1][1] as RequestInit).body as string);
		expect(body).toEqual({ id: 'program-1', title: 'After' });
	});

	it('deletes programs by updating their status', async () => {
		const request = vi
			.fn()
			.mockResolvedValueOnce(mockResponse(200, { data: { id: 'program-1', title: 'Test' } }))
			.mockResolvedValueOnce(mockResponse(200, { data: { id: 'program-1' } }));
		const client = await createBoostcampClient(
			{ authMode: 'token', token: 'abc123' },
			request as never,
		);

		await client.deleteProgram('program-1');

		const body = JSON.parse((request.mock.calls[1][1] as RequestInit).body as string);
		expect(body).toMatchObject({ id: 'program-1', title: 'Test', status: 'deleted' });
	});

	it('creates custom exercises with web muscle metadata', async () => {
		const request = vi.fn().mockResolvedValue(mockResponse(200, { data: { id: 'exercise-1' } }));
		const client = await createBoostcampClient(
			{ authMode: 'token', token: 'abc123' },
			request as never,
		);

		await client.createCustomExercise({
			name: 'API Test Exercise',
			target_type: 'reps',
			type: 'Other',
			muscles: ['Chest'],
		});

		const body = JSON.parse((request.mock.calls[0][1] as RequestInit).body as string);
		expect(body).toMatchObject({
			name: 'API Test Exercise',
			create_from: 'web',
			muscles_list: [{ muscle: 'Chest', percent: 100 }],
		});
	});
});

describe('boostcamp.normalize', () => {
	it('returns BOOSTCAMP_NO_WORKOUTS_FOUND for empty history', () => {
		const result = normalizeTrainingHistory(
			{},
			{
				startDate: '2026-06-01',
				endDate: '2026-06-30',
				timezone: 'Asia/Tokyo',
				weightUnit: 'kg',
				normalize: true,
			},
		);

		expect(result.sessions).toEqual([]);
		expect(result.warnings.map((warning) => warning.code)).toContain('BOOSTCAMP_NO_WORKOUTS_FOUND');
	});

	it('normalizes workouts and summary', () => {
		const result = normalizeTrainingHistory(sampleHistory, {
			startDate: '2026-06-01',
			endDate: '2026-06-30',
			timezone: 'Asia/Tokyo',
			weightUnit: 'kg',
			normalize: true,
		});

		expect(result.sessions).toHaveLength(1);
		expect(result.sessions[0].exercises[0].normalizedName).toBe('bench press');
		expect(result.summary).toEqual({
			sessions: 1,
			exercises: 2,
			totalSets: 3,
			workingSets: 3,
			totalVolumeKg: 1000,
		});
	});

	it('converts lb values to kg', () => {
		const result = normalizeTrainingHistory(
			{
				'2026-06-10': [
					{
						id: 'session-1',
						name: 'Heavy Day',
						records: [
							{
								name: 'Squat',
								sets: [{ archived_reps: 5, archived_weight: 225, target: 5, target_type: 'reps' }],
							},
						],
					},
				],
			},
			{
				startDate: '2026-06-01',
				endDate: '2026-06-30',
				timezone: 'Asia/Tokyo',
				weightUnit: 'lbs',
				normalize: true,
			},
		);

		expect(result.sessions[0].exercises[0].sets[0].weightKg).toBe(102.06);
		expect(result.summary.totalVolumeKg).toBe(510.3);
	});

	it('emits BOOSTCAMP_UNKNOWN_EXERCISE_FORMAT for malformed exercises', () => {
		const result = normalizeTrainingHistory(
			{
				'2026-06-10': [
					{
						id: 'session-1',
						name: 'Malformed',
						records: [{ foo: 'bar' }],
					},
				],
			},
			{
				startDate: '2026-06-01',
				endDate: '2026-06-30',
				timezone: 'Asia/Tokyo',
				weightUnit: 'kg',
				normalize: true,
			},
		);

		expect(result.warnings.map((warning) => warning.code)).toContain(
			'BOOSTCAMP_UNKNOWN_EXERCISE_FORMAT',
		);
	});

	it('omits raw payload when includeRaw is false', () => {
		const normalized = normalizeTrainingHistory(sampleHistory, {
			startDate: '2026-06-01',
			endDate: '2026-06-30',
			timezone: 'Asia/Tokyo',
			weightUnit: 'kg',
			normalize: true,
		});
		const result = buildWorkoutsResult({
			startDate: '2026-06-01',
			endDate: '2026-06-30',
			timezone: 'Asia/Tokyo',
			sessions: normalized.sessions,
			summary: normalized.summary,
			warnings: normalized.warnings,
			raw: null,
		});

		expect(result.raw).toBeNull();
	});

	it('does not include ok or errors in the normalized result', () => {
		const result = buildWorkoutsResult({
			startDate: '2026-06-01',
			endDate: '2026-06-30',
			timezone: 'Asia/Tokyo',
			sessions: [],
			summary: {
				sessions: 0,
				exercises: 0,
				totalSets: 0,
				workingSets: 0,
				totalVolumeKg: 0,
			},
			warnings: [],
			raw: null,
		}) as Record<string, unknown>;

		expect(result.ok).toBeUndefined();
		expect(result.errors).toBeUndefined();
	});

	it('validates date range format and order', () => {
		expect(() => validateDateRange('2026-06-30', '2026-06-01')).toThrow();
		expect(() => validateDateRange('2026/06/01', '2026-06-30')).toThrow();
	});
});
