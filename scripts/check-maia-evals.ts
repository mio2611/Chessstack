// Manual check of which candidate moves get a background Stockfish evaluation
// (no test framework in this project).
//
//   npx tsx scripts/check-maia-evals.ts
//
// Exits non-zero on the first failed assertion. Covers the pure selection
// functions in src/lib/client/evalSelection.ts: the Players / Masters one
// (by share of the listed games) and the Maia one (by probability).

import assert from 'node:assert/strict';
import {
	MAX_EVALUATED_MOVES,
	MIN_EVALUATED_MOVES,
	MIN_GAMES_SHARE,
	MIN_MAIA_PROBABILITY,
	selectMaiaMovesToEvaluate,
	selectMovesToEvaluate
} from '../src/lib/client/evalSelection';

let passed = 0;
function check<T>(name: string, actual: T, expected: T): void {
	assert.deepStrictEqual(actual, expected, name);
	passed++;
	console.log(`ok  ${name}`);
}

const games = (...n: number[]) => n.map((totalGames, i) => ({ san: `m${i + 1}`, totalGames }));
const probs = (...p: number[]) => p.map((probability, i) => ({ san: `m${i + 1}`, probability }));

// Budget the two selections share.
check('budget constants', [MAX_EVALUATED_MOVES, MIN_EVALUATED_MOVES], [5, 1]);
check('thresholds', [MIN_GAMES_SHARE, MIN_MAIA_PROBABILITY], [0.05, 0.05]);

// ── Players / Masters: share of the listed games ────────────────────────────
check('games: no move', selectMovesToEvaluate([]), []);
check('games: a rare move is dropped', selectMovesToEvaluate(games(100, 50, 5)), ['m1', 'm2']);
check('games: exactly 5% is kept', selectMovesToEvaluate(games(95, 5)), ['m1', 'm2']);
check('games: just under 5% is dropped', selectMovesToEvaluate(games(96, 4)), ['m1']);
check('games: capped at the budget', selectMovesToEvaluate(games(10, 10, 10, 10, 10, 10, 10, 10)), [
	'm1',
	'm2',
	'm3',
	'm4',
	'm5'
]);
check('games: no game counted still evaluates the first', selectMovesToEvaluate(games(0, 0)), [
	'm1'
]);
check('games: a single move', selectMovesToEvaluate(games(7)), ['m1']);

// ── Maia: probability ───────────────────────────────────────────────────────
check('maia: no move', selectMaiaMovesToEvaluate([]), []);
check(
	'maia: moves under 5% are dropped',
	selectMaiaMovesToEvaluate(probs(0.4, 0.3, 0.2, 0.06, 0.03, 0.01)),
	['m1', 'm2', 'm3', 'm4']
);
check('maia: exactly 5% is kept', selectMaiaMovesToEvaluate(probs(0.9, 0.05)), ['m1', 'm2']);
check('maia: just under 5% is dropped', selectMaiaMovesToEvaluate(probs(0.9, 0.049)), ['m1']);
check(
	'maia: capped at the budget',
	selectMaiaMovesToEvaluate(probs(0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125)),
	['m1', 'm2', 'm3', 'm4', 'm5']
);
check(
	'maia: the most probable move is evaluated even when it is rare',
	selectMaiaMovesToEvaluate(probs(0.04, 0.03)),
	['m1']
);
check(
	'maia: probabilities are not renormalised on the listed moves',
	selectMaiaMovesToEvaluate(probs(0.02, 0.02)),
	['m1']
);
check('maia: a single move', selectMaiaMovesToEvaluate(probs(1)), ['m1']);

console.log(`\n${passed} checks passed`);
