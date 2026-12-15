// Manual sanity check of the Maia 3 integration (no test framework in this
// project).
//
//   npm ci && node copy-maia-assets.mjs && npx tsx scripts/check-maia.ts
//
// Exits non-zero on the first failed assertion.
//
// What this is NOT: a numerical parity test against the PyTorch
// implementation. That needs reference outputs from the authors' repository,
// which this project does not carry. The checks below catch the integration
// mistakes that matter here: Black's board mirroring, castling and en passant
// in the encoding, legality of the output, and that history and Elo are
// actually used. They run maia3-js directly (maia.ts depends on Svelte runes
// and a browser worker), against the same model file the app serves.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chess } from 'chess.js';
import { Maia3, STARTPOS_FEN } from 'maia3-js/web';

const MODEL = new URL('../static/maia/0.2.0/maia3_5m.onnx', import.meta.url);

const maia = new Maia3({ variant: '5m', modelBytes: readFileSync(MODEL), numThreads: 1 });
await maia.load();

type Dist = Map<string, number>;

async function dist(fen: string, elo = 1500, priorFens?: string[]): Promise<Dist> {
	return (await maia.predict({ fen, selfElo: elo, priorFens, topK: 0 })).moves;
}

function legalUci(fen: string): Set<string> {
	return new Set(
		new Chess(fen).moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ''}`)
	);
}

function totalVariation(a: Dist, b: Dist): number {
	let sum = 0;
	for (const k of new Set([...a.keys(), ...b.keys()]))
		sum += Math.abs((a.get(k) ?? 0) - (b.get(k) ?? 0));
	return sum / 2;
}

// Colour-flipped position: ranks reversed, colours swapped, side to move,
// castling rights and en passant square swapped accordingly.
function flipFen(fen: string): string {
	const [board, turn, castling, ep, half, full] = fen.split(' ');
	const swap = (c: string) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase());
	const b = board
		.split('/')
		.reverse()
		.map((r) => [...r].map((c) => (/[a-zA-Z]/.test(c) ? swap(c) : c)).join(''))
		.join('/');
	const cast =
		castling === '-'
			? '-'
			: [...castling]
					.map(swap)
					.sort((x, y) => 'KQkq'.indexOf(x) - 'KQkq'.indexOf(y))
					.join('');
	const e = ep === '-' ? '-' : `${ep[0]}${9 - Number(ep[1])}`;
	return `${b} ${turn === 'w' ? 'b' : 'w'} ${cast} ${e} ${half} ${full}`;
}

function flipUci(uci: string): string {
	const f = (sq: string) => `${sq[0]}${9 - Number(sq[1])}`;
	return f(uci.slice(0, 2)) + f(uci.slice(2, 4)) + uci.slice(4);
}

let passed = 0;
async function check(name: string, fn: () => Promise<void>) {
	const t0 = performance.now();
	await fn();
	passed++;
	console.log(`ok  ${name} (${Math.round(performance.now() - t0)} ms)`);
}

const POSITIONS = [
	STARTPOS_FEN,
	'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1',
	'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3',
	'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq - 0 5',
	'4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1',
	'r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 0 8'
];

await check('output is a probability distribution over exactly the legal moves', async () => {
	for (const fen of POSITIONS) {
		const d = await dist(fen);
		assert.deepEqual(new Set(d.keys()), legalUci(fen), fen);
		const sum = [...d.values()].reduce((a, b) => a + b, 0);
		assert.ok(Math.abs(sum - 1) < 1e-3, `${fen}: sum ${sum}`);
	}
});

await check('start position: top 3 contains a mainstream first move', async () => {
	const top = [...(await dist(STARTPOS_FEN, 1500)).entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 3)
		.map(([m]) => m);
	assert.ok(
		top.some((m) => ['e2e4', 'd2d4', 'g1f3', 'c2c4'].includes(m)),
		`top 3 was ${top.join(' ')}`
	);
});

await check(
	'colour-flipped positions give the mirrored distribution (Black handling)',
	async () => {
		for (const fen of POSITIONS) {
			const a = await dist(fen);
			const b = await dist(flipFen(fen));
			const mapped: Dist = new Map([...a.entries()].map(([m, p]) => [flipUci(m), p]));
			const tv = totalVariation(mapped, b);
			assert.ok(tv < 0.02, `${fen}: total variation ${tv.toFixed(4)}`);
		}
	}
);

await check('en passant capture is offered and legal', async () => {
	const d = await dist('4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1');
	assert.ok(d.has('e5d6'), 'e5d6 missing');
});

await check('castling rights change the prediction (encoded in the input)', async () => {
	const fen = 'r3k2r/pppq1ppp/2npbn2/2b1p3/2B1P3/2NPBN2/PPPQ1PPP/R3K2R w KQkq - 0 8';
	const withRights = await dist(fen);
	const without = await dist(fen.replace('KQkq', '-'));
	assert.ok(withRights.has('e1g1') && withRights.has('e1c1'), 'castling moves missing');
	assert.ok(!without.has('e1g1'), 'castling should be illegal without rights');
	assert.ok(totalVariation(withRights, without) > 1e-3);
});

await check('history is used and keeps the output valid', async () => {
	const g = new Chess();
	const prior: string[] = [];
	for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5']) {
		prior.push(g.fen());
		g.move(san);
	}
	const fen = g.fen();
	const plain = await dist(fen);
	const withHistory = await dist(fen, 1500, prior);
	assert.deepEqual(new Set(withHistory.keys()), legalUci(fen));
	assert.ok(totalVariation(plain, withHistory) > 0, 'history had no effect');
});

await check('Elo changes the prediction', async () => {
	const fen = 'r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3';
	assert.ok(totalVariation(await dist(fen, 800), await dist(fen, 2400)) > 1e-3);
});

await check('top-K candidates carry a WDL that sums to 1', async () => {
	const r = await maia.predict({ fen: STARTPOS_FEN, selfElo: 1500, topK: 3 });
	assert.equal(r.candidates.length, 3);
	for (const c of r.candidates) {
		assert.ok(Math.abs(c.wdl.win + c.wdl.draw + c.wdl.loss - 1) < 1e-3);
	}
});

await maia.close();
console.log(`\n${passed} checks passed`);
