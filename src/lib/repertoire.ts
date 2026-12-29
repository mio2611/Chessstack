// Repertoire helpers — shared logic for determining the effective start
// position of a repertoire.
//
// A repertoire's "start position" is the FEN where its scope begins.
// Moves before a custom start are lead-in moves (not drilled, not gap-checked).
// When startFen is NULL (default), the scope starts at the standard position,
// for SR cards and for gap checking alike: the user's first move is reviewed
// like any other, and a Black repertoire is checked against every first move
// by White.

import { fenKey, STARTING_FEN } from '#lib/fen.js';

/** Minimal move shape — works with userMove rows. */
interface MoveRow {
	fromFen: string;
	toFen: string;
	san: string;
}

/**
 * Start FEN(s) of a repertoire's scope: which cards are drilled, counted and
 * shown as mature, and which positions the Gap Finder checks.
 */
export function getStartFens(startFen: string | null): string[] {
	return [startFen ?? STARTING_FEN];
}

/**
 * Builds the set of FEN keys that are "in scope" for a repertoire —
 * positions reachable from the effective start position(s) via BFS
 * through the user's move tree.
 *
 * @param startFens  The effective start FENs (from getStartFens)
 * @param moves      All userMove rows for the repertoire
 * @returns          Set of fenKey strings that are in scope
 */
export function buildInScopeFens(startFens: string[], moves: MoveRow[]): Set<string> {
	// Build adjacency map: fenKey(fromFen) → list of moves.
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

	// BFS from each start FEN.
	const inScope = new Set<string>();
	const queue: string[] = [];

	for (const fen of startFens) {
		const key = fenKey(fen);
		if (!inScope.has(key)) {
			inScope.add(key);
			queue.push(key);
		}
	}

	while (queue.length > 0) {
		const current = queue.shift()!;
		const children = adj.get(current);
		if (!children) continue;

		for (const child of children) {
			const childKey = fenKey(child.toFen);
			if (inScope.has(childKey)) continue;
			inScope.add(childKey);
			queue.push(childKey);
		}
	}

	return inScope;
}

/**
 * Reconstruct the SAN move sequence from the standard starting position to
 * targetFen by walking the move tree backwards.
 *
 * When multiple paths exist (transpositions), any one is chosen — all are
 * equally valid for replaying moves to reach the target position.
 *
 * Returns [] if the target is the starting position or unreachable.
 */
export function reconstructPath(moves: MoveRow[], targetFen: string): string[] {
	const targetKey = fenKey(targetFen);
	if (targetKey === STARTING_FEN) return [];

	// Build a reverse map: normalized(toFen) -> { fromFen, san }
	const reverse = new Map<string, { fromFen: string; san: string }>();
	for (const m of moves) {
		reverse.set(fenKey(m.toFen), { fromFen: m.fromFen, san: m.san });
	}

	const pathSans: string[] = [];
	let current = targetKey;

	while (current !== STARTING_FEN) {
		const prev = reverse.get(current);
		if (!prev) break;
		pathSans.unshift(prev.san);
		current = fenKey(prev.fromFen);
	}

	return pathSans;
}
