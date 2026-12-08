// POST /api/puzzles/attempt
//
// Records a puzzle attempt for the current user.
//
// Request body: { puzzleId: string, solved: boolean, timeMs?: number, hintUsed?: boolean }
// Response:     { success: true, rating: number, delta: number | null }
//
// Also updates the user's global puzzle rating (Elo-style). Only the FIRST
// attempt at a given puzzle is rated: a repeated puzzle is partly memorised, so
// it would inflate the rating. A solve with a hint counts as a failure for the
// rating (the attempt itself is still stored as solved). `delta` is null when
// the attempt was not rated.

import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { db } from '#lib/db/index.js';
import { puzzle, puzzleAttempt } from '#lib/db/schema.js';
import { and, count, eq } from 'drizzle-orm';
import { attemptScore } from '#lib/puzzleRating.js';
import { getPuzzleRating, rateAttempt } from '#lib/server/puzzle-rating.js';

export const POST: RequestHandler = async ({ request, locals }) => {
	if (!locals.user) throw error(401, 'Not authenticated');

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Invalid JSON body');
	}

	if (typeof body !== 'object' || body === null) {
		throw error(400, 'Invalid request body');
	}

	const { puzzleId, solved, timeMs, hintUsed } = body as Record<string, unknown>;

	if (typeof puzzleId !== 'string' || puzzleId.length === 0) {
		throw error(400, 'puzzleId must be a non-empty string');
	}
	if (typeof solved !== 'boolean') {
		throw error(400, 'solved must be a boolean');
	}
	if (timeMs !== undefined && timeMs !== null && typeof timeMs !== 'number') {
		throw error(400, 'timeMs must be a number or null');
	}

	if (hintUsed !== undefined && typeof hintUsed !== 'boolean') {
		throw error(400, 'hintUsed must be a boolean');
	}

	const userId = locals.user.id;

	const outcome = await db.transaction(async (tx) => {
		const [{ value: previousAttempts }] = await tx
			.select({ value: count() })
			.from(puzzleAttempt)
			.where(and(eq(puzzleAttempt.userId, userId), eq(puzzleAttempt.puzzleId, puzzleId)));

		await tx.insert(puzzleAttempt).values({
			userId,
			puzzleId,
			solved,
			timeMs: typeof timeMs === 'number' ? Math.round(timeMs) : null,
			attemptedAt: new Date()
		});

		if (previousAttempts > 0) return null; // repeat: not rated

		const [target] = await tx
			.select({ rating: puzzle.rating })
			.from(puzzle)
			.where(eq(puzzle.puzzleId, puzzleId));
		if (!target) return null;

		return rateAttempt(tx, userId, target.rating, attemptScore(solved, hintUsed === true));
	});

	if (outcome) {
		return json({ success: true, rating: outcome.rating, delta: outcome.delta });
	}
	return json({ success: true, rating: await getPuzzleRating(userId), delta: null });
};
