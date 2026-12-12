// Gap Finder — shared logic for detecting uncovered positions.
//
// A "gap" is an opponent-turn position in the user's repertoire where a
// move popular among Lichess players near the user's own rating exists but
// the user has no prepared response to it. For example, if the user plays
// 1.e4 and players in their rating window reply with 1...c5, 1...e5, and
// 1...e6, but the user only has lines after 1...e5, then 1...c5 and
// 1...e6 are gaps. `bookMoveSan` / `bookMoves` below keep their original
// names for API stability, but the candidate moves come from the players
// database (lichess_moves), not an opening book.

import { fenKey, STARTING_FEN } from '#lib/fen.js';
import { lichessMoves } from '#lib/db/schema.js';
import { and, inArray } from 'drizzle-orm';
import { getEffectiveStartFens } from '#lib/repertoire.js';
import { gapRatingWindow } from '#lib/ratings.js';
import type { db } from '#lib/db/index.js';
export { fenKey, STARTING_FEN };

/** A single gap: a player-DB move the user hasn't prepared a response to. */
export interface Gap {
	fromFen: string; // opponent-turn position where the move starts
	bookMoveSan: string; // the candidate move with no user response
	toFen: string; // position after that move (user needs a move here)
	line: string; // comma-separated SAN list for ?line= deep link to Build Mode
	depth: number; // number of half-moves to reach toFen (for ranking)
	gamesPlayed?: number; // games played within the rating window (optional field type; always populated in practice, since every candidate comes from the players DB query)
	popularityPct?: number; // % of games at this position where this move was played
}

/**
 * State of the dashboard "below this position" filter, resolved server-side
 * from the ?from= URL parameter (see gapAnchor.ts).
 */
export type GapAnchorInfo =
	| { status: 'error'; message: string }
	| {
			status: 'ok';
			fen: string; // 4-field normalized FEN of the anchor position
			line: string | null; // comma-separated SAN when the anchor was typed as moves
			name: string | null; // ECO label when the position is named
			present: boolean; // false when the position is not in the repertoire graph
	  };

/** Minimal move shape — works with userMove and the aggregated lichessMoves rows. */
interface MoveRow {
	fromFen: string;
	toFen: string;
	san: string;
	gamesPlayed?: number;
	popularityPct?: number;
}

/**
 * Detects gaps in a user's repertoire by comparing their move tree against
 * the opening book.
 *
 * @param moves      All userMove rows for the repertoire
 * @param bookMoves  Book moves from opponent-turn positions in the repertoire
 * @param color      Which side the user plays ("WHITE" or "BLACK")
 * @param startFens  Optional start FENs — only positions reachable from these
 *                   are checked for gaps. Defaults to [STARTING_FEN].
 * @param anchorScope Optional set of fenKeys (see descendantKeys) — when given,
 *                   only opponent-turn positions inside it are checked, which
 *                   restricts the result to gaps at or below an anchor position.
 * @returns          Sorted array of Gap objects (highest gamesPlayed first).
 *                   Note: this docstring previously said "shallowest first",
 *                   which was already stale before this change — the sort
 *                   has been by popularityPct descending, not by depth.
 */
export function computeGaps(
	moves: MoveRow[],
	bookMoves: MoveRow[],
	color: 'WHITE' | 'BLACK',
	startFens?: string[],
	anchorScope?: Set<string>
): Gap[] {
	// Deliberately no `moves.length === 0` early return: for an empty BLACK
	// repertoire, the very starting position (White to move) is itself a
	// legitimate opponent-turn position that should be checked for gaps
	// (e.g. flagging that 1.e4 has no prepared response yet). getEffectiveStartFens
	// already returns [STARTING_FEN] for an empty repertoire, and every loop
	// below degrades safely to its base case with an empty `moves` array —
	// removing this guard was the actual fix, not a substitute for one.

	// Build the user-turn "covered" set — positions where the user has a move.
	// A position is covered if any userMove starts from it on the user's turn.
	const userTurnChar = color === 'WHITE' ? 'w' : 'b';
	const coveredKeys = new Set<string>();
	for (const m of moves) {
		const turn = m.fromFen.split(' ')[1];
		if (turn === userTurnChar) {
			coveredKeys.add(fenKey(m.fromFen));
		}
	}

	// BFS over user moves from the starting position to reconstruct the SAN
	// path to each position. This gives us the ?line= parameter for Build Mode.
	const adj = new Map<string, MoveRow[]>();
	for (const m of moves) {
		const key = fenKey(m.fromFen);
		let list = adj.get(key);
		if (!list) {
			list = [];
			adj.set(key, list);
		}
		list.push(m);
	}

	const rootKey = fenKey(STARTING_FEN);
	const pathMap = new Map<string, string[]>(); // fenKey → SAN path to reach it
	pathMap.set(rootKey, []);

	const queue: string[] = [rootKey];
	while (queue.length > 0) {
		const current = queue.shift()!;
		const children = adj.get(current);
		if (!children) continue;

		const currentPath = pathMap.get(current)!;
		for (const child of children) {
			const childKey = fenKey(child.toFen);
			if (pathMap.has(childKey)) continue; // already visited
			pathMap.set(childKey, [...currentPath, child.san]);
			queue.push(childKey);
		}
	}

	// Build the set of in-scope positions: only check gaps at positions
	// reachable from the effective start FEN(s).
	const effectiveStarts = startFens ?? [STARTING_FEN];
	const inScopeKeys = new Set<string>();
	const scopeQueue: string[] = [];

	for (const fen of effectiveStarts) {
		const key = fenKey(fen);
		if (!inScopeKeys.has(key)) {
			inScopeKeys.add(key);
			scopeQueue.push(key);
		}
	}

	while (scopeQueue.length > 0) {
		const current = scopeQueue.shift()!;
		const children = adj.get(current);
		if (!children) continue;

		for (const child of children) {
			const childKey = fenKey(child.toFen);
			if (inScopeKeys.has(childKey)) continue;
			inScopeKeys.add(childKey);
			scopeQueue.push(childKey);
		}
	}

	// Find gaps: book moves whose destination is not covered by any user move.
	// Only consider book moves from in-scope positions.
	// Deduplicate by toFen key to avoid counting the same uncovered position
	// multiple times (e.g. reached via transposition).
	const seen = new Set<string>();
	const gaps: Gap[] = [];

	for (const bm of bookMoves) {
		const fromKey = fenKey(bm.fromFen);
		if (!inScopeKeys.has(fromKey)) continue; // outside repertoire scope
		if (anchorScope && !anchorScope.has(fromKey)) continue; // outside the anchor's subtree

		const toKey = fenKey(bm.toFen);
		if (coveredKeys.has(toKey)) continue; // user has a response here
		if (seen.has(toKey)) continue; // already recorded this gap
		seen.add(toKey);

		const pathToFrom = pathMap.get(fromKey);
		if (!pathToFrom) continue; // unreachable from starting position (shouldn't happen)

		const line = [...pathToFrom, bm.san].join(',');
		gaps.push({
			fromFen: bm.fromFen,
			bookMoveSan: bm.san,
			toFen: bm.toFen,
			line,
			depth: pathToFrom.length + 1,
			gamesPlayed: bm.gamesPlayed,
			popularityPct: bm.popularityPct
		});
	}

	// Sort by raw exposure (games played, descending) first, so gaps the
	// user is actually most likely to face come up top regardless of their
	// share of the position — falling back to depth for any gap that
	// somehow lacks a games-played figure. The minGames / minPopularityPct
	// filters applied upstream in loadGapData are unaffected by this: a
	// move must still clear the popularity floor to be considered a gap at
	// all, this only changes the ranking among moves that already cleared it.
	gaps.sort((a, b) => {
		if (a.gamesPlayed !== undefined && b.gamesPlayed !== undefined) {
			return b.gamesPlayed - a.gamesPlayed;
		}
		if (a.gamesPlayed !== undefined) return -1;
		if (b.gamesPlayed !== undefined) return 1;
		return a.depth - b.depth;
	});

	return gaps;
}

/**
 * Formats a comma-separated SAN list into a human-readable move sequence.
 * Example: "e4,c5,Nf3" → "1. e4 c5 2. Nf3"
 */
export function formatLine(line: string): string {
	const sans = line.split(',');
	return sans.map((san, i) => (i % 2 === 0 ? `${Math.floor(i / 2) + 1}. ${san}` : san)).join(' ');
}

/**
 * Walks the full user move tree from the starting position and returns the
 * normalized (4-field) FEN key of every position reached — both user-turn
 * and opponent-turn, including leaf positions with no children yet.
 *
 * This is deliberately broader than "positions that already have a move
 * starting from them": a leaf just created by answering a gap (i.e. the
 * opponent-turn position right after the user's new reply) has no children
 * yet, but it must still be in scope so the next Gap Finder run can query
 * candidate moves for it. Restricting the scope to existing fromFens (the
 * previous approach) silently excluded exactly these freshly-reached
 * positions, so gaps only ever surfaced one ply at a time.
 */
function reachablePositionKeys(moves: MoveRow[]): Set<string> {
	const adj = new Map<string, MoveRow[]>();
	for (const m of moves) {
		const key = fenKey(m.fromFen);
		let list = adj.get(key);
		if (!list) {
			list = [];
			adj.set(key, list);
		}
		list.push(m);
	}

	const rootKey = fenKey(STARTING_FEN);
	const visited = new Set<string>([rootKey]);
	const queue: string[] = [rootKey];
	while (queue.length > 0) {
		const current = queue.shift()!;
		const children = adj.get(current);
		if (!children) continue;
		for (const child of children) {
			const childKey = fenKey(child.toFen);
			if (visited.has(childKey)) continue;
			visited.add(childKey);
			queue.push(childKey);
		}
	}
	return visited;
}

/**
 * Returns the fenKey of every position reachable from the given start keys by
 * following user moves, the start positions themselves included. Works on the
 * position graph (not on move prefixes), so transpositions are handled.
 */
export function descendantKeys(moves: MoveRow[], startKeys: Iterable<string>): Set<string> {
	const adj = new Map<string, MoveRow[]>();
	for (const m of moves) {
		const key = fenKey(m.fromFen);
		let list = adj.get(key);
		if (!list) {
			list = [];
			adj.set(key, list);
		}
		list.push(m);
	}

	const visited = new Set<string>();
	const queue: string[] = [];
	for (const key of startKeys) {
		if (visited.has(key)) continue;
		visited.add(key);
		queue.push(key);
	}
	while (queue.length > 0) {
		const current = queue.shift()!;
		const children = adj.get(current);
		if (!children) continue;
		for (const child of children) {
			const childKey = fenKey(child.toFen);
			if (visited.has(childKey)) continue;
			visited.add(childKey);
			queue.push(childKey);
		}
	}
	return visited;
}

/**
 * Of the given anchor FENs, returns the fenKeys that exist in the repertoire
 * graph (reachable from the starting position). Empty means none of them has
 * been played yet, so no gap can be reported below them.
 */
export function anchorsInRepertoire(moves: MoveRow[], anchorFens: string[]): string[] {
	const reachable = reachablePositionKeys(moves);
	return anchorFens.map(fenKey).filter((key) => reachable.has(key));
}

/**
 * Loads gap data for a repertoire by querying the Lichess player-games
 * database (lichess_moves) over a rating window centered on the user's
 * trainer rating, then running computeGaps. This is the shared pipeline
 * used by both the dashboard page and the /api/gaps endpoint.
 *
 * Popularity is computed per opponent-turn position: for each candidate
 * move, gamesPlayed is its own count within the rating window, and
 * popularityPct is that count divided by the total games played from that
 * position within the same window. A move must clear both a minimum game
 * count (minGames — a sample-size floor, since a move can hit 100% of a
 * two-game sample) and a minimum popularity percentage (minPopularityPct)
 * to be reported as a gap.
 *
 * There is no book-table fallback. A position with no qualifying player
 * data in the rating window simply produces no gap there — the intent is
 * to flag what real opponents near your rating actually play, not
 * unweighted opening theory a 1300 is unlikely to face.
 *
 * @param database          Drizzle db instance
 * @param moves             All userMove rows for the repertoire
 * @param repColor          "WHITE" or "BLACK"
 * @param startFen          Custom start FEN or null for default
 * @param minGames          Minimum games played (within the rating window) for gap inclusion
 * @param minPopularityPct  Minimum % of games at the position for gap inclusion
 * @param trainerRating     User's trainer-mode ELO rating, or null if not set yet
 * @param anchorFens        Optional anchor positions: when given, only gaps at or below
 *                          them are returned (empty if none is in the repertoire)
 */
export async function loadGapData(
	database: typeof db,
	moves: MoveRow[],
	repColor: 'WHITE' | 'BLACK',
	startFen: string | null,
	minGames: number,
	minPopularityPct: number,
	trainerRating: number | null,
	anchorFens?: string[]
): Promise<Gap[]> {
	// No moves.length === 0 guard here either — see the same note in
	// computeGaps. reachablePositionKeys([]) still correctly returns
	// {STARTING_FEN}, so an empty BLACK repertoire still gets checked
	// against the players DB for White's first move.
	const opponentTurnChar = repColor === 'WHITE' ? 'b' : 'w';
	const reachableKeys = reachablePositionKeys(moves);

	// Optional "below this position" scope. Restricting the SQL lookup to the
	// anchor's subtree also keeps the query small.
	let anchorScope: Set<string> | undefined;
	if (anchorFens && anchorFens.length > 0) {
		const present = anchorFens.map(fenKey).filter((key) => reachableKeys.has(key));
		if (present.length === 0) return [];
		anchorScope = descendantKeys(moves, present);
	}

	const opponentFenKeys = [...(anchorScope ?? reachableKeys)].filter(
		(key) => key.split(' ')[1] === opponentTurnChar
	);

	const { brackets } = gapRatingWindow(trainerRating);

	const rawMoves =
		opponentFenKeys.length > 0
			? await database
					.select()
					.from(lichessMoves)
					.where(
						and(
							inArray(lichessMoves.positionFen, opponentFenKeys),
							inArray(lichessMoves.ratingBracket, brackets)
						)
					)
			: [];

	// Aggregate across the bracket window: sum games played per (position,
	// move) so a move that appears in more than one bracket in the window
	// is counted once, then compute each position's total for the
	// percentage denominator.
	const byPositionAndMove = new Map<
		string,
		{ fromFen: string; toFen: string; san: string; gamesPlayed: number }
	>();
	const totalByPosition = new Map<string, number>();

	for (const row of rawMoves) {
		const moveKey = `${row.positionFen}\u0000${row.moveSan}`;
		const existing = byPositionAndMove.get(moveKey);
		if (existing) {
			existing.gamesPlayed += row.gamesPlayed;
		} else {
			byPositionAndMove.set(moveKey, {
				fromFen: row.positionFen,
				toFen: row.resultingFen,
				san: row.moveSan,
				gamesPlayed: row.gamesPlayed
			});
		}
		totalByPosition.set(
			row.positionFen,
			(totalByPosition.get(row.positionFen) ?? 0) + row.gamesPlayed
		);
	}

	const candidateMoves: MoveRow[] = [];
	for (const move of byPositionAndMove.values()) {
		const total = totalByPosition.get(move.fromFen) ?? 0;
		const popularityPct = total > 0 ? (move.gamesPlayed / total) * 100 : 0;
		if (move.gamesPlayed < minGames) continue;
		if (popularityPct < minPopularityPct) continue;
		candidateMoves.push({ ...move, popularityPct });
	}

	const startFens = getEffectiveStartFens(startFen, moves, repColor);
	return computeGaps(moves, candidateMoves, repColor, startFens, anchorScope);
}
