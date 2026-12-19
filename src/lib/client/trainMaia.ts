// Helpers for the Maia move source on /train.
//
// Everything here is pure (no engine, no DOM) so the page stays thin and the
// threshold logic can be checked in isolation.

import { fenKey } from '#lib/fen.js';
import type { EvalResult } from './stockfish';
import type { MaiaMove } from './maia';

/**
 * A player move outside the repertoire that drops the evaluation (from the
 * player's point of view) by at least this many centipawns ends the session.
 */
export const MAIA_BLUNDER_THRESHOLD_CP = 100;

/**
 * Stockfish depth used for the blunder check. Shallower than TARGET_DEPTH on
 * purpose: it runs twice per player move, on a possibly slow device.
 * To calibrate (12 to 14) against real positions, gambits included.
 */
export const MAIA_CHECK_DEPTH = 12;

/**
 * Maia moves below this probability are never played, so the computer does
 * not drift into implausible moves. The remaining moves are sampled
 * proportionally to their probability. The best move is always kept.
 */
export const MAIA_MIN_PROBABILITY = 0.05;

/** Elo choices offered in the setup (what Maia imitates). */
export const MAIA_ELO_OPTIONS = [1100, 1300, 1500, 1700, 1900, 2100] as const;
export const MAIA_DEFAULT_SELF_ELO = 1500;

/** A mate score is mapped far outside any centipawn eval, nearer mates scoring higher. */
const MATE_CP = 10000;

/** Centipawn value of an engine result, from the side to move's point of view. */
export function evalToCp(result: Pick<EvalResult, 'evalCp' | 'evalMate'>): number | null {
	if (result.evalMate !== null) {
		const sign = result.evalMate >= 0 ? 1 : -1;
		return sign * (MATE_CP - Math.min(Math.abs(result.evalMate), 100));
	}
	return result.evalCp;
}

/**
 * Evaluation lost by the player with the move just played.
 *
 * `before` is the position the player moved from (player to move), `after`
 * the position reached (opponent to move). Both scores are from the side to
 * move's point of view, so `after` is negated to get the player's view:
 * loss = before - (-after) = before + after. Returns null if either eval is
 * missing a score.
 */
export function evalLossCp(
	before: Pick<EvalResult, 'evalCp' | 'evalMate'>,
	after: Pick<EvalResult, 'evalCp' | 'evalMate'>
): number | null {
	const b = evalToCp(before);
	const a = evalToCp(after);
	if (b === null || a === null) return null;
	return b + a;
}

/** Format a centipawn value for display (pawns, signed). */
export function formatCp(cp: number): string {
	if (Math.abs(cp) >= MATE_CP - 100) return cp > 0 ? 'mate for you' : 'mate against you';
	const pawns = (cp / 100).toFixed(2);
	return cp >= 0 ? `+${pawns}` : pawns;
}

/**
 * Pick a Maia move: drop moves under MAIA_MIN_PROBABILITY (keeping the most
 * likely one), then sample proportionally. `random` is injectable for checks.
 */
export function sampleMaiaMove(
	moves: readonly MaiaMove[],
	random: () => number = Math.random
): MaiaMove | null {
	if (moves.length === 0) return null;
	// `moves` comes sorted most likely first, but do not rely on it.
	const best = moves.reduce((a, b) => (b.probability > a.probability ? b : a));
	const pool = moves.filter((m) => m.probability >= MAIA_MIN_PROBABILITY);
	if (!pool.includes(best)) pool.push(best);

	const total = pool.reduce((sum, m) => sum + m.probability, 0);
	if (total <= 0) return best;
	let threshold = random() * total;
	for (const m of pool) {
		threshold -= m.probability;
		if (threshold <= 0) return m;
	}
	return pool[pool.length - 1];
}

/** Key of one repertoire edge: position before the move to position after it. */
export function repertoireEdgeKey(fromFen: string, toFen: string): string {
	return `${fenKey(fromFen)}>${fenKey(toFen)}`;
}

/**
 * Set of repertoire edges, keyed by position (not by path), so a move reached
 * through a transposition still counts as "in the repertoire".
 */
export function buildRepertoireEdges(
	moves: readonly { fromFen: string; toFen: string }[]
): ReadonlySet<string> {
	return new Set(moves.map((m) => repertoireEdgeKey(m.fromFen, m.toFen)));
}
