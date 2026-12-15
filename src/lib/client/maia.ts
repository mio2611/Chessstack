// Client-side Maia 3 (human-like move prediction) — runs entirely in the
// browser via maia3-js and onnxruntime-web (WASM), no server round-trip.
//
// Maia predicts what a player of a given Elo is LIKELY to play. Its output is
// a prediction, not an observed frequency: never merge it into the
// Players/Masters statistics or their colouring.
//
// Assets: the 5M model and the ORT WASM runtime are served from this
// application's own origin (static/maia/<version>/ and static/ort/<version>/,
// copied from node_modules by copy-maia-assets.mjs on every build, not
// committed). Nothing is fetched from Hugging Face or a CDN. The version in
// the directory name makes the URL change with the package, which also keeps
// maia3-js's Cache Storage (keyed by URL) from serving a stale model.
//
// No Cross-Origin-Opener/Embedder-Policy headers are set by this app, so ORT
// runs single-threaded, on the main thread: one prediction with the 5M model
// measured about 130 ms in Node/WASM (policy plus 5 WDL passes), short enough
// not to need ORT's worker mode. That mode (`proxy: true`) is untested in the
// browser here; consider it, after testing, for the 23M and 79M variants.
//
// Health mirrors the Stockfish engine (stockfish.ts): idle → loading → ready,
// or failed. `failed` is permanent until resetMaia(), which must only be
// called from a user-initiated action, never from a loop. Anything that makes
// the model unusable (model or WASM that never loads, an inference that
// throws or goes silent) moves it to `failed` and surfaces as a
// MaiaUnavailableError. Invalid input (bad FEN, no legal move) is NOT a
// health problem: it throws a RangeError and leaves the state alone.
//
// Calls are serialised: one ORT session, one inference at a time. A call
// whose AbortSignal fires while it is still queued is dropped without ever
// reaching the model.

import { Chess } from 'chess.js';
import type { Maia3 } from 'maia3-js/web';
import { maiaStatus } from './maiaStatus.svelte';

// Keep in step with copy-maia-assets.mjs, which fails the build if the
// installed packages differ.
export const MAIA3_JS_VERSION = '0.2.0';
export const ORT_VERSION = '1.31.1';

const MODEL_URL = `/maia/${MAIA3_JS_VERSION}/maia3_5m.onnx`;
const WASM_PATHS = `/ort/${ORT_VERSION}/`;

// A load that takes longer than this (model download + ORT start) is treated
// as failed, as with Stockfish's handshake timeout. Generous: 21MB over a
// home network.
const LOAD_TIMEOUT_MS = 60 * 1000;

// One inference (policy pass plus the top-K WDL passes) never legitimately
// takes this long for the 5M model.
const PREDICT_TIMEOUT_MS = 30 * 1000;

// Starting value for the Elo selector (the one used in maia3-js's own
// examples). maia3-js accepts 0 to 5000 and clamps outside it; which range the
// model is actually reliable on is not verified here.
export const MAIA_DEFAULT_ELO = 1500;

// Candidates that also get a per-move WDL evaluation (one extra forward pass
// each). 0 = policy only.
export const MAIA_DEFAULT_TOP_K = 5;

export type MaiaUnavailableReason = 'load' | 'timeout' | 'predict';

/**
 * Maia cannot be used. `reason`:
 *  - 'load': the model or the ORT runtime never came up;
 *  - 'timeout': a load or an inference went silent (LOAD_TIMEOUT_MS /
 *    PREDICT_TIMEOUT_MS);
 *  - 'predict': an inference threw after the model had loaded.
 * Once raised the model stays failed until resetMaia().
 */
export class MaiaUnavailableError extends Error {
	readonly reason: MaiaUnavailableReason;

	constructor(reason: MaiaUnavailableReason, options?: { cause?: unknown }) {
		super(`Maia model is not available (${reason})`, options);
		this.name = 'MaiaUnavailableError';
		this.reason = reason;
	}
}

export interface MaiaWdl {
	win: number;
	draw: number;
	loss: number;
}

export interface MaiaMove {
	/** UCI move, in the caller's frame (not mirrored). */
	uci: string;
	/** Policy probability over the legal moves; they sum to ~1. */
	probability: number;
	/** Only for the top-K moves; from the mover's point of view, after the move. */
	wdl?: MaiaWdl;
}

export interface MaiaPrediction {
	/** Every legal move, most likely first. */
	moves: MaiaMove[];
	/** Current position, from the side to move's point of view. */
	wdl: MaiaWdl;
}

export interface MaiaPredictInput {
	fen: string;
	/** Elo of the side to move (maia3-js clamps it to 0..5000). */
	selfElo: number;
	/** Opponent Elo; defaults to selfElo. */
	oppoElo?: number;
	/**
	 * Positions played before `fen`, oldest first, excluding `fen` itself.
	 * Maia 3 uses up to the last 8; without them it only sees the board.
	 */
	priorFens?: string[];
	topK?: number;
	signal?: AbortSignal;
}

let instance: Maia3 | null = null;
let readyPromise: Promise<Maia3> | null = null;
let failure: MaiaUnavailableError | null = null;
let state: 'idle' | 'loading' | 'ready' | 'failed' = 'idle';

// Read through a function so TypeScript does not keep a stale narrowing of
// the module-level variable across an await.
function currentState(): typeof state {
	return state;
}

// Single place where the health state changes: keeps the reactive mirror
// read by the UI (maiaStatus) in step with the internal state.
function setState(next: typeof state, reason: MaiaUnavailableReason | null = null): void {
	state = next;
	maiaStatus.state = next;
	maiaStatus.reason = reason;
}

function markFailed(err: MaiaUnavailableError): MaiaUnavailableError {
	if (state !== 'failed') {
		failure = err;
		setState('failed', err.reason);
	}
	return failure ?? err;
}

function withTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const t = setTimeout(() => reject(onTimeout()), ms);
		p.then(
			(v) => {
				clearTimeout(t);
				resolve(v);
			},
			(e) => {
				clearTimeout(t);
				reject(e);
			}
		);
	});
}

async function startLoading(): Promise<Maia3> {
	failure = null;
	setState('loading');
	try {
		const { Maia3 } = await import('maia3-js/web');
		const maia = new Maia3({
			variant: '5m',
			url: MODEL_URL,
			wasmPaths: WASM_PATHS
		});
		await withTimeout(maia.load(), LOAD_TIMEOUT_MS, () => new MaiaUnavailableError('timeout'));
		instance = maia;
		setState('ready');
		return maia;
	} catch (e) {
		throw markFailed(
			e instanceof MaiaUnavailableError ? e : new MaiaUnavailableError('load', { cause: e })
		);
	}
}

/**
 * Returns the loaded model, starting the load if needed. Throws
 * MaiaUnavailableError if the model is (or becomes) failed.
 */
async function ensureMaia(): Promise<Maia3> {
	if (currentState() === 'failed') throw failure ?? new MaiaUnavailableError('load');
	if (currentState() === 'idle') {
		readyPromise = startLoading();
		// The callers that await it receive the rejection; this only prevents
		// an unhandled-rejection report when nobody is awaiting at that moment.
		readyPromise.catch(() => undefined);
	}
	return readyPromise!;
}

/**
 * Starts loading the model without running an inference (e.g. when the Maia
 * tab is first shown), so the first prediction does not pay for the download.
 * Never throws: a failure shows up in maiaStatus.
 */
export function preloadMaia(): void {
	ensureMaia().catch(() => undefined);
}

/**
 * Drops a failed model so the next call starts a fresh load. No-op in any
 * other state. Only ever call it from a user-initiated action (a retry
 * button), never automatically: a loop calling it would retry a broken load,
 * and wait out its timeout, for every position.
 */
export function resetMaia(): void {
	if (currentState() !== 'failed') return;
	const old = instance;
	instance = null;
	readyPromise = null;
	failure = null;
	setState('idle');
	old?.close().catch(() => undefined);
}

let queue: Promise<unknown> = Promise.resolve();

function abortError(): DOMException {
	return new DOMException('Maia prediction aborted', 'AbortError');
}

/**
 * Predicts the moves a player of `selfElo` is likely to play.
 *
 * Throws RangeError on an unusable position (invalid FEN, game over), which
 * says nothing about the model's health; MaiaUnavailableError if the model is
 * (or becomes) failed; AbortError if `signal` fired before the call started.
 */
export function predictMoves(input: MaiaPredictInput): Promise<MaiaPrediction> {
	const run = async (): Promise<MaiaPrediction> => {
		if (input.signal?.aborted) throw abortError();

		let board: Chess;
		try {
			board = new Chess(input.fen);
		} catch {
			throw new RangeError(`Invalid FEN: ${input.fen}`);
		}
		if (board.isGameOver()) throw new RangeError('No legal move in this position');

		const maia = await ensureMaia();
		if (input.signal?.aborted) throw abortError();

		try {
			const r = await withTimeout(
				maia.predict({
					fen: input.fen,
					selfElo: input.selfElo,
					oppoElo: input.oppoElo,
					priorFens: input.priorFens?.slice(-8),
					topK: input.topK ?? MAIA_DEFAULT_TOP_K
				}),
				PREDICT_TIMEOUT_MS,
				() => new MaiaUnavailableError('timeout')
			);
			const wdlByMove = new Map(r.candidates.map((c) => [c.uci, c.wdl]));
			const moves: MaiaMove[] = [...r.moves.entries()]
				.map(([uci, probability]) => ({ uci, probability, wdl: wdlByMove.get(uci) }))
				.sort((a, b) => b.probability - a.probability);
			return { moves, wdl: r.wdl };
		} catch (e) {
			throw markFailed(
				e instanceof MaiaUnavailableError ? e : new MaiaUnavailableError('predict', { cause: e })
			);
		}
	};

	const result = queue.then(run, run);
	queue = result.catch(() => undefined);
	return result;
}
