import { randomBytes } from 'node:crypto';
import type {
	BoostcampCredentialsData,
	BoostcampCustomExerciseInput,
	BoostcampIssue,
	BoostcampProgramPayload,
} from './boostcamp.types';

const DEFAULT_API_BASE_URL = 'https://newapi.boostcamp.app/api/www';
const FIREBASE_API_KEY = 'AIzaSyAEJcoGF-5ueF3bvaujcJm2PUV7RHKQwTw';
const FIREBASE_LOGIN_URL = `https://www.googleapis.com/identitytoolkit/v3/relyingparty/verifyPassword?key=${FIREBASE_API_KEY}`;

export interface BoostcampApiClient {
	getUserProfile(): Promise<unknown>;
	getTrainingHistory(timezoneOffset: number): Promise<unknown>;
	listPrograms(current?: number, pageSize?: number): Promise<unknown>;
	getProgram(programId: string): Promise<unknown>;
	createProgram(program: BoostcampProgramPayload): Promise<unknown>;
	updateProgram(programId: string, patch: BoostcampProgramPayload): Promise<unknown>;
	deleteProgram(programId: string): Promise<unknown>;
	listMasterExercises(): Promise<unknown>;
	listCustomExercises(): Promise<unknown>;
	getCustomExerciseCount(): Promise<unknown>;
	createCustomExercise(exercise: BoostcampCustomExerciseInput): Promise<unknown>;
	updateCustomExercise(
		exerciseId: string,
		exercise: BoostcampCustomExerciseInput,
	): Promise<unknown>;
}

interface BoostcampErrorLike extends Error {
	code: string;
	status?: number;
	details?: Record<string, unknown>;
}

interface ResponseLike {
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
	text(): Promise<string>;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<ResponseLike>;

export async function createBoostcampClient(
	credentials: BoostcampCredentialsData,
	request: FetchLike = fetch as FetchLike,
): Promise<BoostcampApiClient> {
	const baseUrl = (credentials.apiBaseUrl?.trim() || DEFAULT_API_BASE_URL).replace(/\/+$/u, '');
	const headers = await resolveBoostcampAuthHeaders(credentials, request);

	return {
		async getUserProfile() {
			return await postJson(request, `${baseUrl}/users/get`, {}, headers);
		},
		async getTrainingHistory(timezoneOffset: number) {
			return await postJson(
				request,
				`${baseUrl}/programs/history`,
				{ timezone_offset: timezoneOffset },
				headers,
			);
		},
		async listPrograms(current = 1, pageSize = 200) {
			return await postJson(
				request,
				`${baseUrl}/programs/user_programs/list`,
				{
					pagination: {
						current: requirePositiveInteger(current, 'Current page'),
						pageSize: requirePositiveInteger(pageSize, 'Page size'),
					},
				},
				headers,
			);
		},
		async getProgram(programId: string) {
			return await getProgramDetail(request, baseUrl, headers, programId);
		},
		async createProgram(program: BoostcampProgramPayload) {
			return await postJson(
				request,
				`${baseUrl}/programs/user_program/new_create`,
				prepareDraftProgram(program),
				headers,
			);
		},
		async updateProgram(programId: string, patch: BoostcampProgramPayload) {
			assertDoesNotPublish(patch);
			const id = requireNonEmptyString(programId, 'Program ID');
			const current = await getProgramData(request, baseUrl, headers, id);
			return await postJson(
				request,
				`${baseUrl}/programs/user_program/update`,
				{ ...current, ...patch, id },
				headers,
			);
		},
		async deleteProgram(programId: string) {
			const id = requireNonEmptyString(programId, 'Program ID');
			const current = await getProgramData(request, baseUrl, headers, id);
			return await postJson(
				request,
				`${baseUrl}/programs/user_program/update`,
				{ ...current, id, status: 'deleted' },
				headers,
			);
		},
		async listMasterExercises() {
			return await postJson(request, `${baseUrl}/master-exercise/list`, {}, headers);
		},
		async listCustomExercises() {
			return await postJson(request, `${baseUrl}/user_exercise/list`, {}, headers);
		},
		async getCustomExerciseCount() {
			return await postJson(request, `${baseUrl}/user_exercise/count`, {}, headers);
		},
		async createCustomExercise(exercise: BoostcampCustomExerciseInput) {
			const payload = prepareCustomExercise(exercise);
			return await postJson(
				request,
				`${baseUrl}/user_exercise/create`,
				{
					...payload,
					create_from: 'web',
					muscles_list: payload.muscles.map((muscle) => ({ muscle, percent: 100 })),
				},
				headers,
			);
		},
		async updateCustomExercise(exerciseId: string, exercise: BoostcampCustomExerciseInput) {
			return await postJson(
				request,
				`${baseUrl}/user_exercise/update`,
				{
					id: requireNonEmptyString(exerciseId, 'Exercise ID'),
					...prepareCustomExercise(exercise),
				},
				headers,
			);
		},
	};
}

async function getProgramDetail(
	request: FetchLike,
	baseUrl: string,
	headers: Record<string, string>,
	programId: string,
) {
	return await postJson(
		request,
		`${baseUrl}/programs/user_program/share_detail`,
		{ program_id: requireNonEmptyString(programId, 'Program ID') },
		headers,
	);
}

async function getProgramData(
	request: FetchLike,
	baseUrl: string,
	headers: Record<string, string>,
	programId: string,
) {
	const response = await getProgramDetail(request, baseUrl, headers, programId);
	const data = unwrapResponseData(response);
	if (!data || typeof data !== 'object' || Array.isArray(data)) {
		throw boostcampError(
			'Boostcamp program detail did not contain an object.',
			'BOOSTCAMP_PARSE_FAILED',
		);
	}

	return data as Record<string, unknown>;
}

function prepareDraftProgram(program: BoostcampProgramPayload): Record<string, unknown> {
	if (!program || typeof program !== 'object' || Array.isArray(program)) {
		throw boostcampError('Program JSON must be an object.', 'INVALID_REQUEST');
	}

	assertDoesNotPublish(program);
	if (!Array.isArray(program.weeks) || !Array.isArray(program.variations)) {
		throw boostcampError(
			'Program JSON must include weeks and variations arrays.',
			'INVALID_REQUEST',
		);
	}

	const title = requireNonEmptyString(program.title, 'Program title');
	return {
		...program,
		title,
		slug: asOptionalString(program.slug)?.trim() || createProgramSlug(title),
		source: asOptionalString(program.source)?.trim() || 'user created',
		status: 'draft',
		publish_status: Array.isArray(program.publish_status) ? program.publish_status : [],
	};
}

function createProgramSlug(title: string) {
	const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
	const prefix = Array.from(randomBytes(6), (value) => alphabet[value % alphabet.length]).join('');
	const normalizedTitle = title
		.normalize('NFKD')
		.replace(/\p{M}+/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, '-')
		.replace(/^-+|-+$/gu, '');

	return normalizedTitle ? `${prefix}-${normalizedTitle}` : prefix;
}

function assertDoesNotPublish(program: BoostcampProgramPayload) {
	const publishStatus = Array.isArray(program.publish_status) ? program.publish_status : [];
	if (program.status === 'published' || publishStatus.includes('published')) {
		throw boostcampError('Publishing programs is not supported by this node.', 'INVALID_REQUEST');
	}
}

function prepareCustomExercise(
	exercise: BoostcampCustomExerciseInput,
): BoostcampCustomExerciseInput {
	const muscles = Array.isArray(exercise.muscles)
		? exercise.muscles.map((muscle) => muscle.trim()).filter(Boolean)
		: [];
	if (muscles.length === 0) {
		throw boostcampError('At least one muscle is required.', 'INVALID_REQUEST');
	}

	if (exercise.target_type !== 'reps' && exercise.target_type !== 'time') {
		throw boostcampError('Target type must be reps or time.', 'INVALID_REQUEST');
	}

	return {
		name: requireNonEmptyString(exercise.name, 'Exercise name'),
		target_type: exercise.target_type,
		type: requireNonEmptyString(exercise.type, 'Exercise equipment'),
		muscles,
		video: asOptionalString(exercise.video)?.trim() || '',
	};
}

function requireNonEmptyString(value: unknown, label: string) {
	if (typeof value !== 'string' || !value.trim()) {
		throw boostcampError(`${label} is required.`, 'INVALID_REQUEST');
	}

	return value.trim();
}

function requirePositiveInteger(value: number, label: string) {
	if (!Number.isInteger(value) || value < 1) {
		throw boostcampError(`${label} must be a positive integer.`, 'INVALID_REQUEST');
	}

	return value;
}

function unwrapResponseData(value: unknown) {
	if (value && typeof value === 'object' && 'data' in value) {
		return (value as Record<string, unknown>).data;
	}

	return value;
}
export async function resolveBoostcampAuthHeaders(
	credentials: BoostcampCredentialsData,
	request: FetchLike = fetch as FetchLike,
): Promise<Record<string, string>> {
	return await buildAuthHeaders(credentials, request);
}

export function coerceCredentials(rawValue: Record<string, unknown>): BoostcampCredentialsData {
	return {
		authMode: (rawValue.authMode as BoostcampCredentialsData['authMode']) ?? 'emailPassword',
		email: asOptionalString(rawValue.email),
		password: asOptionalString(rawValue.password),
		token: asOptionalString(rawValue.token),
		sessionCookie: asOptionalString(rawValue.sessionCookie),
		apiBaseUrl: asOptionalString(rawValue.apiBaseUrl),
	};
}

export function toBoostcampIssue(error: unknown): BoostcampIssue {
	if (isBoostcampError(error)) {
		return {
			code: error.code,
			message: error.message,
			details: {
				...(error.status ? { status: error.status } : {}),
				...(error.details ?? {}),
			},
		};
	}

	if (error instanceof Error) {
		return {
			code: 'INVALID_REQUEST',
			message: error.message,
		};
	}

	return {
		code: 'INVALID_REQUEST',
		message: 'An unknown error occurred.',
	};
}

async function buildAuthHeaders(
	credentials: BoostcampCredentialsData,
	request: FetchLike,
): Promise<Record<string, string>> {
	const headers: Record<string, string> = {
		Accept: '*/*',
		'Content-Type': 'application/json; charset=UTF-8',
		Origin: 'https://www.boostcamp.app',
		Referer: 'https://www.boostcamp.app/',
		'User-Agent':
			'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
	};

	switch (credentials.authMode) {
		case 'token': {
			if (!credentials.token?.trim()) {
				throw boostcampError('Boostcamp token is missing.', 'INVALID_REQUEST');
			}

			headers.Authorization = `FirebaseIdToken:${credentials.token.trim()}`;
			return headers;
		}
		case 'sessionCookie': {
			if (!credentials.sessionCookie?.trim()) {
				throw boostcampError('Boostcamp session cookie is missing.', 'INVALID_REQUEST');
			}

			headers.Cookie = credentials.sessionCookie.trim();
			return headers;
		}
		case 'emailPassword':
		default: {
			const email = credentials.email?.trim();
			const password = credentials.password ?? '';
			if (!email || !password) {
				throw boostcampError('Boostcamp email and password are required.', 'INVALID_REQUEST');
			}

			const response = await postJson(
				request,
				FIREBASE_LOGIN_URL,
				{
					email,
					password,
					returnSecureToken: true,
				},
				{
					'Content-Type': 'application/json',
				},
				true,
			);
			const token = asOptionalString((response as Record<string, unknown>).idToken);
			if (!token) {
				throw boostcampError(
					'Boostcamp login did not return a Firebase token.',
					'BOOSTCAMP_AUTH_FAILED',
				);
			}

			headers.Authorization = `FirebaseIdToken:${token}`;
			return headers;
		}
	}
}

async function postJson(
	request: FetchLike,
	url: string,
	body: Record<string, unknown>,
	headers: Record<string, string>,
	isLogin = false,
) {
	let response: ResponseLike;
	try {
		response = await fetchWithTimeout(request, url, {
			method: 'POST',
			headers,
			body: JSON.stringify(body),
		});
	} catch (error) {
		if (error instanceof Error && error.name === 'AbortError') {
			throw boostcampError('Boostcamp request timed out.', 'BOOSTCAMP_REQUEST_TIMEOUT');
		}

		throw boostcampError(
			`Boostcamp request failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
			'BOOSTCAMP_API_UNAVAILABLE',
		);
	}

	if (!response.ok) {
		const bodyText = await safeReadText(response);
		throw boostcampError(
			buildFailureMessage(response.status, isLogin),
			mapStatusToErrorCode(response.status, isLogin),
			response.status,
			bodyText ? { body: truncate(bodyText, 600) } : undefined,
		);
	}

	try {
		return await response.json();
	} catch (error) {
		throw boostcampError(
			`Boostcamp returned invalid JSON: ${error instanceof Error ? error.message : 'Unknown error'}`,
			'BOOSTCAMP_PARSE_FAILED',
			response.status,
		);
	}
}

async function fetchWithTimeout(request: FetchLike, url: string, init: RequestInit) {
	const controller = new AbortController();
	const timeoutId = setTimeout(() => controller.abort(), 10000);

	try {
		return await request(url, {
			...init,
			signal: controller.signal,
		});
	} finally {
		clearTimeout(timeoutId);
	}
}

function mapStatusToErrorCode(status: number, isLogin: boolean) {
	if (status === 401 || status === 403 || (isLogin && status === 400)) {
		return 'BOOSTCAMP_AUTH_FAILED';
	}

	if (status === 429) {
		return 'BOOSTCAMP_RATE_LIMITED';
	}

	if (status >= 500) {
		return 'BOOSTCAMP_API_UNAVAILABLE';
	}

	return 'INVALID_REQUEST';
}

function buildFailureMessage(status: number, isLogin: boolean) {
	if (status === 401 || status === 403 || (isLogin && status === 400)) {
		return 'Boostcamp authentication failed.';
	}

	if (status === 429) {
		return 'Boostcamp rate limited the request.';
	}

	if (status >= 500) {
		return 'Boostcamp API is currently unavailable.';
	}

	return `Boostcamp request failed with status ${status}.`;
}

async function safeReadText(response: ResponseLike) {
	try {
		return await response.text();
	} catch {
		return '';
	}
}

function truncate(value: string, maxLength: number) {
	return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value;
}

function asOptionalString(value: unknown) {
	return typeof value === 'string' ? value : undefined;
}

function boostcampError(
	message: string,
	code: string,
	status?: number,
	details?: Record<string, unknown>,
): BoostcampErrorLike {
	const error = new Error(message) as BoostcampErrorLike;
	error.name = 'BoostcampApiError';
	error.code = code;
	error.status = status;
	error.details = details;
	return error;
}

function isBoostcampError(error: unknown): error is BoostcampErrorLike {
	return (
		error instanceof Error &&
		'code' in error &&
		typeof (error as Record<string, unknown>).code === 'string'
	);
}
