// Database access for the adaptive puzzle rating.
//
//   - getPuzzleRating(userId)  reads the user's rating (default when no row)
//   - rateAttempt(tx, ...)     applies one rated attempt inside a transaction

import { db } from '#lib/db/index.js';
import { puzzleRating } from '#lib/db/schema.js';
import { eq } from 'drizzle-orm';
import { DEFAULT_PUZZLE_RATING, applyPuzzleResult } from '#lib/puzzleRating.js';

// Transaction type extracted from db.transaction() callback parameter
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The user's current puzzle rating, or the default when they have none yet. */
export async function getPuzzleRating(userId: number): Promise<number> {
	const [row] = await db
		.select({ rating: puzzleRating.rating })
		.from(puzzleRating)
		.where(eq(puzzleRating.userId, userId));
	return row?.rating ?? DEFAULT_PUZZLE_RATING;
}

/**
 * Apply one rated attempt to the user's rating and return the new rating and
 * the change. The row is created on first use; it is locked (FOR UPDATE) while
 * the new value is computed so that two simultaneous attempts cannot overwrite
 * each other.
 */
export async function rateAttempt(
	tx: Transaction,
	userId: number,
	puzzleRatingValue: number,
	score: 0 | 1
): Promise<{ rating: number; delta: number }> {
	await tx
		.insert(puzzleRating)
		.values({ userId, updatedAt: new Date() })
		.onConflictDoNothing({ target: puzzleRating.userId });

	const [current] = await tx
		.select({ rating: puzzleRating.rating, ratedAttempts: puzzleRating.ratedAttempts })
		.from(puzzleRating)
		.where(eq(puzzleRating.userId, userId))
		.for('update');

	const result = applyPuzzleResult(current.rating, current.ratedAttempts, puzzleRatingValue, score);

	await tx
		.update(puzzleRating)
		.set({
			rating: result.rating,
			ratedAttempts: current.ratedAttempts + 1,
			updatedAt: new Date()
		})
		.where(eq(puzzleRating.userId, userId));

	return result;
}
