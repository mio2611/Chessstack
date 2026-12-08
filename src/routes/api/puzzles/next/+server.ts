// GET /api/puzzles/next
//
// Returns one random puzzle.
// Accepts query parameters for filtering:
//   families  — comma-separated list of normalized opening families
//               (optional: when omitted, puzzles of any opening are eligible)
//   minRating — minimum puzzle rating (optional)
//   maxRating — maximum puzzle rating (optional)
//   themes    — comma-separated theme filter (optional, any match)
//   auto      — "1" to pick the difficulty automatically from the user's
//               puzzle rating (minRating / maxRating are then ignored)
//
// Prefers puzzles the user hasn't attempted yet. If all matching puzzles
// have been attempted, returns a previously-attempted one.
//
// In auto mode the puzzle is picked within a window around the user's rating
// (see RATING_WINDOWS). The window widens when the pool is too small, and the
// response carries the window actually used as `ratingWindow` (null when the
// rating filter had to be dropped).

import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import type { SQL } from 'drizzle-orm';
import { db } from '#lib/db/index.js';
import { puzzle, puzzleAttempt } from '#lib/db/schema.js';
import { eq, and, sql, gte, lte, notInArray } from 'drizzle-orm';
import { RATING_WINDOWS } from '#lib/puzzleRating.js';
import { getPuzzleRating } from '#lib/server/puzzle-rating.js';

export const GET: RequestHandler = async ({ url, locals }) => {
	if (!locals.user) throw error(401, 'Not authenticated');

	const userId = locals.user.id;

	// Parse filter parameters
	const familiesParam = url.searchParams.get('families');
	let families: string[] = [];
	if (familiesParam !== null) {
		families = familiesParam.split(',').filter((f) => f.length > 0);
		if (families.length === 0) {
			throw error(400, 'families must contain at least one opening family when provided');
		}
	}

	const minRating = url.searchParams.get('minRating');
	const maxRating = url.searchParams.get('maxRating');
	const themesParam = url.searchParams.get('themes');
	const colorParam = url.searchParams.get('color'); // 'WHITE' or 'BLACK'
	const auto = url.searchParams.get('auto') === '1';

	// Build the WHERE conditions
	const conditions: SQL[] = [];

	// Opening filter (only when families were given): prefix-match, each family
	// becomes a LIKE 'family%' clause. Escape the backslash (LIKE escape
	// character) and the wildcards (% and _) in user input before appending %.
	if (families.length > 0) {
		const likePatterns = families.map((f) => `${f.replace(/[\\%_]/g, '\\$&')}%`);
		conditions.push(
			sql`${puzzle.openingFamily} LIKE ANY(ARRAY[${sql.join(
				likePatterns.map((p) => sql`${p}`),
				sql`, `
			)}])`
		);
	}

	if (!auto && minRating) {
		const min = parseInt(minRating);
		if (!isNaN(min)) conditions.push(gte(puzzle.rating, min));
	}
	if (!auto && maxRating) {
		const max = parseInt(maxRating);
		if (!isNaN(max)) conditions.push(lte(puzzle.rating, max));
	}
	// Color filter: the FEN's active color is who plays the setup move (opponent).
	// User plays the opposite side. So WHITE repertoire → FEN turn = 'b', BLACK → 'w'.
	if (colorParam === 'WHITE') {
		conditions.push(sql`split_part(${puzzle.fen}, ' ', 2) = 'b'`);
	} else if (colorParam === 'BLACK') {
		conditions.push(sql`split_part(${puzzle.fen}, ' ', 2) = 'w'`);
	}

	if (themesParam) {
		// Match puzzles that contain ANY of the specified themes.
		// Theme names are camelCase identifiers (e.g. "mateIn2", "fork") — reject
		// anything else to prevent regex metacharacter injection.
		const themes = themesParam.split(',').filter((t) => t.length > 0 && /^\w+$/.test(t));
		if (themes.length > 0) {
			// Each theme must appear as a word in the space-separated themes field
			const themeConditions = themes.map((t) => sql`${puzzle.themes} ~ ${'\\m' + t + '\\M'}`);
			conditions.push(sql`(${sql.join(themeConditions, sql` OR `)})`);
		}
	}

	// Subquery for puzzle IDs the user has already attempted — avoids loading
	// all attempted IDs into memory by letting the database handle the filtering.
	const attemptedSubquery = db
		.select({ puzzleId: puzzleAttempt.puzzleId })
		.from(puzzleAttempt)
		.where(eq(puzzleAttempt.userId, userId));

	// One random puzzle matching `extra` on top of the base filters; restricted
	// to puzzles the user has not attempted when `unattemptedOnly` is set.
	const pick = async (extra: SQL[], unattemptedOnly: boolean) => {
		const where = unattemptedOnly
			? [...conditions, ...extra, notInArray(puzzle.puzzleId, attemptedSubquery)]
			: [...conditions, ...extra];
		const [row] = await db
			.select()
			.from(puzzle)
			.where(and(...where))
			.orderBy(sql`RANDOM()`)
			.limit(1);
		return row;
	};

	if (auto) {
		// Automatic difficulty: stay close to the user's rating. Order of
		// preference: a new puzzle in the narrowest window that has one, then a
		// repeat in the narrowest window that has one, then (only if the pool
		// has nothing within the widest window) no rating filter at all.
		const rating = await getPuzzleRating(userId);
		const windows = RATING_WINDOWS.map((w) => ({
			min: rating - w,
			max: rating + w,
			extra: [gte(puzzle.rating, rating - w), lte(puzzle.rating, rating + w)]
		}));

		for (const unattemptedOnly of [true, false]) {
			for (const w of windows) {
				const row = await pick(w.extra, unattemptedOnly);
				if (row) return json({ ...row, ratingWindow: { min: w.min, max: w.max } });
			}
		}
		for (const unattemptedOnly of [true, false]) {
			const row = await pick([], unattemptedOnly);
			if (row) return json({ ...row, ratingWindow: null });
		}
		return json(null);
	}

	// Manual mode: try to find an unattempted puzzle first, then any matching one.
	const result = (await pick([], true)) ?? (await pick([], false));

	if (!result) {
		return json(null);
	}

	return json(result);
};
