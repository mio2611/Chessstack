// Adaptive puzzle rating (pure functions, no database access).
//
// The user has one global Elo-style puzzle rating. Each first attempt at a
// puzzle is a game against the puzzle's own rating: solving it without help
// scores 1, failing it (or solving it with a hint) scores 0.

import { computeRatingChange } from '#lib/trainer.js';

/** Rating of a user who has no puzzle_rating row yet. */
export const DEFAULT_PUZZLE_RATING = 1500;

/** Bounds of the stored rating (Lichess puzzle ratings roughly span this range). */
export const MIN_PUZZLE_RATING = 400;
export const MAX_PUZZLE_RATING = 3200;

/** Number of rated attempts during which the rating moves with the large K. */
export const CALIBRATION_ATTEMPTS = 20;
const K_CALIBRATION = 40;
const K_STEADY = 24;

/**
 * Half-widths of the automatic rating window, tried in order: the puzzles are
 * picked within [rating - w, rating + w]. The window widens when the pool of
 * matching puzzles is too small for the narrower one.
 */
export const RATING_WINDOWS = [100, 200, 400, 800] as const;

/** K-factor: large while the rating is still converging, smaller afterwards. */
export function puzzleKFactor(ratedAttempts: number): number {
	return ratedAttempts < CALIBRATION_ATTEMPTS ? K_CALIBRATION : K_STEADY;
}

/** Elo score of an attempt: only a solve without hint counts as a success. */
export function attemptScore(solved: boolean, hintUsed: boolean): 0 | 1 {
	return solved && !hintUsed ? 1 : 0;
}

/**
 * New rating after one rated attempt.
 *
 * @param rating         the user's current puzzle rating
 * @param ratedAttempts  number of rated attempts so far (before this one)
 * @param puzzleRating   the rating of the puzzle that was attempted
 * @param score          1 for a clean solve, 0 otherwise
 */
export function applyPuzzleResult(
	rating: number,
	ratedAttempts: number,
	puzzleRating: number,
	score: 0 | 1
): { rating: number; delta: number } {
	const change = computeRatingChange(score, puzzleRating, rating, puzzleKFactor(ratedAttempts));
	const next = Math.min(MAX_PUZZLE_RATING, Math.max(MIN_PUZZLE_RATING, rating + change));
	return { rating: next, delta: next - rating };
}
