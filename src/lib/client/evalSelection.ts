// Which candidate moves get a background Stockfish evaluation (and therefore
// a color) in the Players, Masters and Maia tabs. Pure functions and constants,
// no browser, Svelte or engine dependency: scripts/check-maia-evals.ts imports
// this file directly from Node. playerEvals.ts re-exports everything here.

/** Upper bound on evaluated (and therefore colored) moves per position. */
export const MAX_EVALUATED_MOVES = 5;

/** A move beyond the first MIN_EVALUATED_MOVES is only evaluated if it accounts for at least this share of the games listed for the position. */
export const MIN_GAMES_SHARE = 0.05;

/** Always evaluate at least this many moves (when they exist), whatever their share of the games: guarantees the most played move is colored even if the shares are degenerate (no game counted, very scattered list). Every move is compared with the parent position, not with its siblings, so one is enough. */
export const MIN_EVALUATED_MOVES = 1;

/** A Maia move beyond the first MIN_EVALUATED_MOVES is only evaluated if its probability is at least this. Maia's probabilities are already normalised over every legal move, so unlike the game shares above they are compared as they are, not as a share of the listed moves. */
export const MIN_MAIA_PROBABILITY = 0.05;

interface MoveStat {
	san: string;
	totalGames: number;
}

/**
 * Picks which moves to evaluate: the most played ones, at most
 * MAX_EVALUATED_MOVES, dropping any beyond the first MIN_EVALUATED_MOVES
 * whose share of the listed games is below MIN_GAMES_SHARE. `moves` must be
 * sorted by totalGames descending (as /api/players returns them).
 */
export function selectMovesToEvaluate(moves: MoveStat[]): string[] {
	const total = moves.reduce((sum, m) => sum + m.totalGames, 0);
	const selected: string[] = [];
	for (const m of moves) {
		if (selected.length >= MAX_EVALUATED_MOVES) break;
		const keep =
			selected.length < MIN_EVALUATED_MOVES ||
			(total > 0 && m.totalGames / total >= MIN_GAMES_SHARE);
		if (!keep) break;
		selected.push(m.san);
	}
	return selected;
}

interface MaiaMoveProbability {
	san: string;
	probability: number;
}

/**
 * Same budget as selectMovesToEvaluate for Maia's predictions: at most
 * MAX_EVALUATED_MOVES moves, dropping any beyond the first MIN_EVALUATED_MOVES
 * whose probability is below MIN_MAIA_PROBABILITY. `moves` must be sorted by
 * probability descending (as the Maia tab lists them).
 */
export function selectMaiaMovesToEvaluate(moves: MaiaMoveProbability[]): string[] {
	const selected: string[] = [];
	for (const m of moves) {
		if (selected.length >= MAX_EVALUATED_MOVES) break;
		const keep = selected.length < MIN_EVALUATED_MOVES || m.probability >= MIN_MAIA_PROBABILITY;
		if (!keep) break;
		selected.push(m.san);
	}
	return selected;
}
