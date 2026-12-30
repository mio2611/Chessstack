// Find the path of repertoire moves leading from the starting position to a
// target position. Used by the /build?fen= deep link: only moves already saved
// in the repertoire are walked, so opening such a link never writes anything.

import { fenKey, STARTING_FEN } from './fen.js';

interface PathMove {
	fromFen: string;
	toFen: string;
	san: string;
}

// Cost of leaving the preferred move order. Large enough that following the
// preferred moves always beats a shorter route through other moves.
const OFF_LINE_COST = 1000;

/**
 * Returns the moves from the starting position to `targetFen`, or null when the
 * target is not connected to the start. `preferred` is a SAN list (typically the
 * reviewed game) used only to choose between transpositions.
 */
export function findRepertoirePath<T extends PathMove>(
	moves: T[],
	targetFen: string,
	preferred: string[] = []
): T[] | null {
	const byFrom: Record<string, T[]> = {};
	for (const m of moves) (byFrom[fenKey(m.fromFen)] ??= []).push(m);

	const start = fenKey(STARTING_FEN);
	const target = fenKey(targetFen);
	const best: Record<string, number> = { [start]: 0 };
	const queue: { key: string; cost: number; path: T[] }[] = [{ key: start, cost: 0, path: [] }];

	while (queue.length > 0) {
		// Repertoires are small: a sorted array is enough as a priority queue.
		queue.sort((a, b) => a.cost - b.cost);
		const node = queue.shift()!;
		if (node.key === target) return node.path;

		for (const move of byFrom[node.key] ?? []) {
			const step = preferred[node.path.length] === move.san ? 1 : OFF_LINE_COST;
			const cost = node.cost + step;
			const key = fenKey(move.toFen);
			if (key in best && best[key] <= cost) continue;
			best[key] = cost;
			queue.push({ key, cost, path: [...node.path, move] });
		}
	}
	return null;
}
