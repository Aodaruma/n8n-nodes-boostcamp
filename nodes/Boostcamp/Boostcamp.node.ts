import type {
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { coerceCredentials, createBoostcampClient, toBoostcampIssue } from './boostcamp.api';
import {
	buildWorkoutsResult,
	getTimezoneOffsetMinutes,
	normalizeTrainingHistory,
	validateDateRange,
} from './boostcamp.normalize';
import type {
	BoostcampCustomExerciseInput,
	BoostcampProgramPayload,
	BoostcampWorkoutsResult,
} from './boostcamp.types';

type BoostcampOperation =
	| 'createCustomExercise'
	| 'createProgram'
	| 'deleteProgram'
	| 'getCustomExerciseCount'
	| 'getExercises'
	| 'getProgram'
	| 'getPrograms'
	| 'getWorkoutSummary'
	| 'getWorkouts'
	| 'testAuth'
	| 'updateCustomExercise'
	| 'updateProgram';

const DEFAULT_PROGRAM_JSON = JSON.stringify(
	{
		title: 'My Boostcamp Program',
		description: '',
		difficulties: [],
		equipments: [],
		goals: [],
		thumbnail: '',
		time_per_workout: 0,
		status: 'draft',
		publish_status: [],
		source: 'user created',
		weeks: [{ days: [{}] }],
		weekdays: [],
		days_per_week: 1,
		variations: [
			{
				name: 'default',
				description: '',
				weeks: [{ days: [{}] }],
				weekdays: [],
				workouts: [
					{
						week: 0,
						day: 0,
						name: 'Day 1',
						description: '',
						exercises: [],
					},
				],
			},
		],
	},
	null,
	2,
);

export class Boostcamp implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Boostcamp',
		name: 'boostcamp',
		icon: { light: 'file:boostcamp.svg', dark: 'file:boostcamp.dark.svg' },
		group: ['input'],
		version: 1,
		subtitle: '={{$parameter["operation"]}}',
		description: 'Access workouts, programs, and exercises from the unofficial Boostcamp API',
		defaults: {
			name: 'Boostcamp',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'boostcampApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Create Custom Exercise',
						value: 'createCustomExercise',
					},
					{
						name: 'Create Program',
						value: 'createProgram',
					},
					{
						name: 'Delete Program',
						value: 'deleteProgram',
					},
					{
						name: 'Get Custom Exercise Count',
						value: 'getCustomExerciseCount',
					},
					{
						name: 'Get Exercises',
						value: 'getExercises',
					},
					{
						name: 'Get Program',
						value: 'getProgram',
					},
					{
						name: 'Get Programs',
						value: 'getPrograms',
					},
					{
						name: 'Get Workout Summary',
						value: 'getWorkoutSummary',
					},
					{
						name: 'Get Workouts',
						value: 'getWorkouts',
					},
					{
						name: 'Test Auth',
						value: 'testAuth',
					},
					{
						name: 'Update Custom Exercise',
						value: 'updateCustomExercise',
					},
					{
						name: 'Update Program',
						value: 'updateProgram',
					},
				],
				default: 'testAuth',
			},
			{
				displayName: 'Current Page',
				name: 'currentPage',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 1,
				displayOptions: { show: { operation: ['getPrograms'] } },
			},
			{
				displayName: 'Page Size',
				name: 'pageSize',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 500 },
				default: 200,
				displayOptions: { show: { operation: ['getPrograms'] } },
			},
			{
				displayName: 'Program ID',
				name: 'programId',
				type: 'string',
				default: '',
				required: true,
				displayOptions: {
					show: { operation: ['getProgram', 'updateProgram', 'deleteProgram'] },
				},
			},
			{
				displayName: 'Program JSON',
				name: 'programJson',
				type: 'json',
				default: DEFAULT_PROGRAM_JSON,
				description: 'Program payload. Creation is always forced to draft and cannot publish.',
				displayOptions: { show: { operation: ['createProgram'] } },
			},
			{
				displayName: 'Program Patch',
				name: 'programPatch',
				type: 'json',
				default: '{}',
				description: 'Fields to merge into the current program. Publishing is rejected.',
				displayOptions: { show: { operation: ['updateProgram'] } },
			},
			{
				displayName: 'Confirm Delete',
				name: 'confirmDelete',
				type: 'boolean',
				default: false,
				description: 'Whether to mark the selected program as deleted',
				displayOptions: { show: { operation: ['deleteProgram'] } },
			},
			{
				displayName: 'Exercise Scope',
				name: 'exerciseScope',
				type: 'options',
				options: [
					{ name: 'All', value: 'all' },
					{ name: 'Custom', value: 'custom' },
					{ name: 'Master', value: 'master' },
				],
				default: 'all',
				displayOptions: { show: { operation: ['getExercises'] } },
			},
			{
				displayName: 'Exercise ID',
				name: 'exerciseId',
				type: 'string',
				default: '',
				required: true,
				displayOptions: { show: { operation: ['updateCustomExercise'] } },
			},
			{
				displayName: 'Exercise Name',
				name: 'exerciseName',
				type: 'string',
				default: '',
				required: true,
				displayOptions: {
					show: { operation: ['createCustomExercise', 'updateCustomExercise'] },
				},
			},
			{
				displayName: 'Target Type',
				name: 'targetType',
				type: 'options',
				options: [
					{ name: 'Reps', value: 'reps' },
					{ name: 'Time', value: 'time' },
				],
				default: 'reps',
				displayOptions: {
					show: { operation: ['createCustomExercise', 'updateCustomExercise'] },
				},
			},
			{
				displayName: 'Equipment',
				name: 'equipment',
				type: 'options',
				options: [
					{ name: 'Barbell', value: 'Barbell' },
					{ name: 'Bodyweight', value: 'Bodyweight' },
					{ name: 'Cable', value: 'Cable' },
					{ name: 'Cardio', value: 'Cardio' },
					{ name: 'Dumbbell', value: 'Dumbbell' },
					{ name: 'Kettlebell', value: 'Kettlebell' },
					{ name: 'Machine', value: 'Machine' },
					{ name: 'Other', value: 'Other' },
					{ name: 'Safety Bar', value: 'Safety Bar' },
					{ name: 'Smith Machine', value: 'Smith Machine' },
				],
				default: 'Other',
				displayOptions: {
					show: { operation: ['createCustomExercise', 'updateCustomExercise'] },
				},
			},
			{
				displayName: 'Muscles',
				name: 'muscles',
				type: 'multiOptions',
				options: [
					{ name: 'Abductors', value: 'Abductors' },
					{ name: 'Abs', value: 'Abs' },
					{ name: 'Adductors', value: 'Adductors' },
					{ name: 'Biceps', value: 'Biceps' },
					{ name: 'Calves', value: 'Calves' },
					{ name: 'Chest', value: 'Chest' },
					{ name: 'Forearms', value: 'Forearms' },
					{ name: 'Front Delts', value: 'Front Delts' },
					{ name: 'Full-Body', value: 'Full-Body' },
					{ name: 'Glutes', value: 'Glutes' },
					{ name: 'Hamstrings', value: 'Hamstrings' },
					{ name: 'Lats', value: 'Lats' },
					{ name: 'Lower Back', value: 'Lower Back' },
					{ name: 'Middle Delts', value: 'Middle Delts' },
					{ name: 'Neck', value: 'Neck' },
					{ name: 'Olympic', value: 'Olympic' },
					{ name: 'Other', value: 'Other' },
					{ name: 'Quadriceps', value: 'Quadriceps' },
					{ name: 'Rear Delts', value: 'Rear Delts' },
					{ name: 'Triceps', value: 'Triceps' },
					{ name: 'Upper Back', value: 'Upper Back' },
				],
				default: [],
				required: true,
				displayOptions: {
					show: { operation: ['createCustomExercise', 'updateCustomExercise'] },
				},
			},
			{
				displayName: 'YouTube Video URL',
				name: 'videoUrl',
				type: 'string',
				default: '',
				displayOptions: {
					show: { operation: ['createCustomExercise', 'updateCustomExercise'] },
				},
			},
			{
				displayName: 'Start Date',
				name: 'startDate',
				type: 'string',
				default: '',
				placeholder: '2026-06-07',
				displayOptions: {
					show: {
						operation: ['getWorkouts', 'getWorkoutSummary'],
					},
				},
			},
			{
				displayName: 'End Date',
				name: 'endDate',
				type: 'string',
				default: '',
				placeholder: '2026-06-13',
				displayOptions: {
					show: {
						operation: ['getWorkouts', 'getWorkoutSummary'],
					},
				},
			},
			{
				displayName: 'Timezone',
				name: 'timezone',
				type: 'string',
				default: 'Asia/Tokyo',
				displayOptions: {
					show: {
						operation: ['getWorkouts', 'getWorkoutSummary'],
					},
				},
			},
			{
				displayName: 'Normalize',
				name: 'normalize',
				type: 'boolean',
				default: true,
				description: 'Whether to normalize exercise names and set metadata',
				displayOptions: {
					show: {
						operation: ['getWorkouts', 'getWorkoutSummary'],
					},
				},
			},
			{
				displayName: 'Include Raw',
				name: 'includeRaw',
				type: 'boolean',
				default: false,
				description: 'Whether to include the filtered raw Boostcamp payload in the output',
				displayOptions: {
					show: {
						operation: ['getWorkouts', 'getWorkoutSummary'],
					},
				},
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const credentials = coerceCredentials(
					(await this.getCredentials('boostcampApi')) as IDataObject,
				);
				const client = await createBoostcampClient(credentials);
				const operation = this.getNodeParameter('operation', itemIndex) as BoostcampOperation;

				let result: IDataObject;
				if (operation === 'testAuth') {
					result = (await executeTestAuth(client)) as unknown as IDataObject;
				} else if (operation === 'getWorkouts' || operation === 'getWorkoutSummary') {
					const startDate = this.getNodeParameter('startDate', itemIndex) as string;
					const endDate = this.getNodeParameter('endDate', itemIndex) as string;
					const timezone = this.getNodeParameter('timezone', itemIndex) as string;
					const normalize = this.getNodeParameter('normalize', itemIndex, true) as boolean;
					const includeRaw = this.getNodeParameter('includeRaw', itemIndex, false) as boolean;

					validateDateRange(startDate, endDate);
					const referenceDate = midRangeDate(startDate, endDate);
					const timezoneOffset = getTimezoneOffsetMinutes(timezone, referenceDate);
					const [profileResponse, historyResponse] = await Promise.all([
						client.getUserProfile(),
						client.getTrainingHistory(timezoneOffset),
					]);
					const profile = unwrapData(profileResponse);
					const historyData = unwrapData(historyResponse);
					const weightUnit = extractWeightUnit(profile);
					const normalized = normalizeTrainingHistory(historyData, {
						startDate,
						endDate,
						timezone,
						weightUnit,
						normalize,
					});

					const workoutsResult: BoostcampWorkoutsResult = buildWorkoutsResult({
						startDate,
						endDate,
						timezone,
						sessions: operation === 'getWorkoutSummary' ? [] : normalized.sessions,
						summary: normalized.summary,
						warnings: normalized.warnings,
						raw: includeRaw ? normalized.filteredRaw : null,
					});
					workoutsResult.account = {
						id: asString((profile as IDataObject)?.id),
						name: asString((profile as IDataObject)?.name),
						displayName: asString((profile as IDataObject)?.displayName),
						email: asString((profile as IDataObject)?.email),
						weightUnit,
					};
					result = workoutsResult as unknown as IDataObject;
				} else if (operation === 'getPrograms') {
					const currentPage = this.getNodeParameter('currentPage', itemIndex) as number;
					const pageSize = this.getNodeParameter('pageSize', itemIndex) as number;
					result = apiResult(operation, await client.listPrograms(currentPage, pageSize));
				} else if (operation === 'getProgram') {
					const programId = this.getNodeParameter('programId', itemIndex) as string;
					result = apiResult(operation, await client.getProgram(programId));
				} else if (operation === 'createProgram') {
					const program = parseObjectParameter(
						this.getNodeParameter('programJson', itemIndex),
						'Program JSON',
						this,
						itemIndex,
					) as BoostcampProgramPayload;
					result = apiResult(operation, await client.createProgram(program));
				} else if (operation === 'updateProgram') {
					const programId = this.getNodeParameter('programId', itemIndex) as string;
					const patch = parseObjectParameter(
						this.getNodeParameter('programPatch', itemIndex),
						'Program Patch',
						this,
						itemIndex,
					) as BoostcampProgramPayload;
					result = apiResult(operation, await client.updateProgram(programId, patch));
				} else if (operation === 'deleteProgram') {
					if (!(this.getNodeParameter('confirmDelete', itemIndex) as boolean)) {
						throw new NodeOperationError(
							this.getNode(),
							'Confirm Delete must be enabled before deleting a program.',
							{ itemIndex },
						);
					}
					const programId = this.getNodeParameter('programId', itemIndex) as string;
					result = apiResult(operation, await client.deleteProgram(programId));
				} else if (operation === 'getExercises') {
					const scope = this.getNodeParameter('exerciseScope', itemIndex) as
						| 'all'
						| 'custom'
						| 'master';
					if (scope === 'master') {
						result = apiResult(operation, await client.listMasterExercises());
					} else if (scope === 'custom') {
						result = apiResult(operation, await client.listCustomExercises());
					} else {
						const [master, custom, customCount] = await Promise.all([
							client.listMasterExercises(),
							client.listCustomExercises(),
							client.getCustomExerciseCount(),
						]);
						result = {
							source: 'boostcamp',
							operation,
							data: {
								master: unwrapData(master),
								custom: unwrapData(custom),
								customCount: unwrapData(customCount),
							} as never,
						};
					}
				} else if (operation === 'getCustomExerciseCount') {
					result = apiResult(operation, await client.getCustomExerciseCount());
				} else {
					const exercise = getCustomExerciseInput(this, itemIndex);
					if (operation === 'createCustomExercise') {
						result = apiResult(operation, await client.createCustomExercise(exercise));
					} else {
						const exerciseId = this.getNodeParameter('exerciseId', itemIndex) as string;
						result = apiResult(operation, await client.updateCustomExercise(exerciseId, exercise));
					}
				}

				returnData.push({
					json: result as unknown as IDataObject,
					pairedItem: itemIndex,
				});
			} catch (error) {
				const issue = toBoostcampIssue(error);
				const nodeError = new NodeOperationError(this.getNode(), issue.message, {
					itemIndex,
					description: issue.code,
				});

				if (this.continueOnFail()) {
					returnData.push({
						json: {},
						pairedItem: itemIndex,
						error: nodeError,
					});
					continue;
				}

				throw nodeError;
			}
		}

		return [returnData];
	}
}

async function executeTestAuth(
	client: Awaited<ReturnType<typeof createBoostcampClient>>,
): Promise<BoostcampWorkoutsResult> {
	const response = unwrapData(await client.getUserProfile());
	const profile = (response ?? {}) as IDataObject;
	const weightUnit = extractWeightUnit(profile);

	return {
		source: 'boostcamp',
		account: {
			id: asString(profile.id),
			name: asString(profile.name),
			displayName: asString(profile.displayName),
			email: asString(profile.email),
			weightUnit,
		},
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
	};
}

function unwrapData(value: unknown) {
	if (value && typeof value === 'object' && 'data' in (value as Record<string, unknown>)) {
		return (value as Record<string, unknown>).data;
	}

	return value;
}

function apiResult(operation: BoostcampOperation, response: unknown): IDataObject {
	return {
		source: 'boostcamp',
		operation,
		data: unwrapData(response) as never,
	};
}

function parseObjectParameter(
	value: unknown,
	label: string,
	context: IExecuteFunctions,
	itemIndex: number,
): Record<string, unknown> {
	let parsed = value;
	if (typeof value === 'string') {
		try {
			parsed = JSON.parse(value) as unknown;
		} catch (error) {
			throw new NodeOperationError(
				context.getNode(),
				`${label} must be valid JSON: ${error instanceof Error ? error.message : 'Parse failed'}`,
				{ itemIndex },
			);
		}
	}

	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new NodeOperationError(context.getNode(), `${label} must contain a JSON object.`, {
			itemIndex,
		});
	}

	return parsed as Record<string, unknown>;
}

function getCustomExerciseInput(
	context: IExecuteFunctions,
	itemIndex: number,
): BoostcampCustomExerciseInput {
	return {
		name: context.getNodeParameter('exerciseName', itemIndex) as string,
		target_type: context.getNodeParameter('targetType', itemIndex) as 'reps' | 'time',
		type: context.getNodeParameter('equipment', itemIndex) as string,
		muscles: context.getNodeParameter('muscles', itemIndex) as string[],
		video: context.getNodeParameter('videoUrl', itemIndex) as string,
	};
}
function extractWeightUnit(profile: unknown) {
	if (!profile || typeof profile !== 'object') {
		return undefined;
	}

	const preference = (profile as Record<string, unknown>).preference;
	if (!preference || typeof preference !== 'object') {
		return undefined;
	}

	return asString((preference as Record<string, unknown>).weightUnit);
}

function midRangeDate(startDate: string, endDate: string) {
	const start = new Date(`${startDate}T00:00:00Z`).getTime();
	const end = new Date(`${endDate}T00:00:00Z`).getTime();
	return new Date(start + (end - start) / 2);
}

function asString(value: unknown) {
	return typeof value === 'string' ? value : undefined;
}
