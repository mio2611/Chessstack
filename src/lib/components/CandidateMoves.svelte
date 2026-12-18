<!--
	CandidateMoves — sidebar panel for Build Mode and Review Mode.

	Shows suggested moves at the current board position, drawn from six
	independent sources — each with its own loading state so results appear
	as soon as they're available:

	  • Book — shared opening book moves (instant, local DB)
	  • Masters — Chessmont master game statistics & W/D/L stats (instant, local DB)
	  • Stars — moves from specific famous players like Magnus, Fischer, etc. (instant, local DB)
	  • Players — Lichess player game statistics by rating bracket (instant, local DB)
	  • Maia — what a player of a chosen Elo is LIKELY to play, predicted in the
	    browser by Maia 3 (a prediction, not observed frequencies)
	  • Engine — Stockfish top-N analysis (~2-10s)

	Six tabs switch between the sources. Book tab is shown first; if there
	are no book moves the Masters tab is activated automatically, then Stars,
	then Players, then Maia (which always has an answer, so the cascade stops
	there unless Maia is unavailable, in which case it falls through to Engine).

	When the user clicks a candidate, onSelectMove is called with the SAN of
	that move. When the user hovers over a candidate, onHoverMove is called
	with the SAN (or null on mouse leave) so the parent can draw arrows.

	The evaluation score (Engine tab) is always shown from white's perspective:
	  +0.45 = white is 0.45 pawns better
	  -1.20 = black is 1.20 pawns better
	  #3    = white mates in 3
	  -#3   = black mates in 3
-->

<script lang="ts">
	import { untrack } from 'svelte';
	import { RATING_BRACKETS, DEFAULT_BRACKET_ID } from '#lib/ratings.js';
	import { Chess } from 'chess.js';
	import { SvelteMap } from 'svelte/reactivity';
	import {
		evaluateChildren,
		cancelChildEvals,
		selectMaiaMovesToEvaluate,
		selectMovesToEvaluate,
		type ChildEval
	} from '#lib/client/playerEvals.js';
	import {
		EngineUnavailableError,
		evaluatePositionMultiPv,
		cancelInteractiveSearches,
		resetEngine,
		TARGET_DEPTH as ENGINE_TARGET_DEPTH,
		type MultiPvLine
	} from '#lib/client/stockfish.js';
	import { engineStatus } from '#lib/client/engineStatus.svelte.js';
	import {
		MAIA_DEFAULT_ELO,
		predictMoves as predictMaiaMoves,
		resetMaia
	} from '#lib/client/maia.js';
	import { maiaStatus } from '#lib/client/maiaStatus.svelte.js';
	import { getCachedEngineLines, cacheEngineLines } from '#lib/client/engineCache.js';

	// How long to wait after the position stops changing before starting a
	// depth-20 search. Without this, clicking through several positions in
	// quick succession (Build mode) would fire a search per click — each one
	// superseding the last (see evaluatePositionMultiPv's `interactive`
	// flag) but still costing a wasted ucinewgame/isready round-trip and a
	// moment of burned CPU before being cancelled.
	const ENGINE_DEBOUNCE_MS = 350;

	// Number of lines the Engine tab asks for (and part of the cache key).
	const ENGINE_LINES = 3;

	// Same idea for the child-move evals of the Players and Masters tabs, with
	// a longer delay: they are lower priority than the Engine tab and
	// pointless to start for a position the user is about to leave.
	const CHILD_EVAL_DEBOUNCE_MS = 600;

	interface Candidate {
		san: string;
		uci: string;
		evalCp: number | null;
		evalMate: number | null;
		isBook: boolean;
		annotation: string | null;
		openingName: string | null;
	}

	type TabId = 'book' | 'masters' | 'stars' | 'players' | 'maia' | 'engine';

	interface MastersMove {
		san: string;
		white: number;
		draws: number;
		black: number;
		totalGames: number;
	}

	interface Props {
		currentFen: string;
		onSelectMove: (san: string) => void;
		onHoverMove?: (san: string | null) => void;
		disabled?: boolean;
		playerColor?: 'WHITE' | 'BLACK';
		/** Index of the keyboard-highlighted candidate (parent-controlled). */
		highlightedIndex?: number | null;
		/** Fires whenever the active tab's candidate SAN list changes. */
		onCandidatesChanged?: (sans: string[]) => void;
		/** Parent requests a tab switch (set to null after applying). */
		requestedTab?: TabId | null;
		/** Fires whenever the active tab changes. */
		onTabChanged?: (tab: TabId) => void;
		/** Fires whenever the top-line engine eval changes. */
		onEvalChanged?: (evalCp: number | null, evalMate: number | null, loading: boolean) => void;
		/** Fires whenever engine candidates update (at each depth). */
		onEngineCandidatesChanged?: (
			candidates: { san: string; evalCp: number | null; evalMate: number | null }[]
		) => void;
		/** Rating bracket ID (0–7) for the Players tab. */
		playersRatingBracket?: number;
		/** Fires when the user changes the Players rating bracket. */
		onPlayersSettingsChanged?: (bracket: number) => void;
		/** Player slug for the Stars tab (null = first available). */
		starsPlayerSlug?: string | null;
		/** Fires when the user changes the Stars player selection. */
		onStarsSettingsChanged?: (slug: string) => void;
		/** Elo the Maia tab predicts moves for (global setting). */
		maiaElo?: number;
		/** Fires when the user changes the Maia Elo. */
		onMaiaSettingsChanged?: (elo: number) => void;
		/**
		 * Positions played before `currentFen`, oldest first, excluding it. Maia 3
		 * uses up to the last 8; without them it only sees the board.
		 */
		priorFens?: string[];
	}

	let {
		currentFen,
		onSelectMove,
		onHoverMove,
		disabled = false,
		playerColor = 'WHITE',
		highlightedIndex = null,
		onCandidatesChanged,
		requestedTab = null,
		onTabChanged,
		onEvalChanged,
		onEngineCandidatesChanged,
		playersRatingBracket = DEFAULT_BRACKET_ID,
		onPlayersSettingsChanged,
		starsPlayerSlug = null,
		onStarsSettingsChanged,
		maiaElo = MAIA_DEFAULT_ELO,
		onMaiaSettingsChanged,
		priorFens = []
	}: Props = $props();

	// ── Book state ────────────────────────────────────────────────────────────
	let bookCandidates = $state<Candidate[]>([]);
	let bookLoading = $state(false);
	let bookError = $state(false);

	// ── Engine state ──────────────────────────────────────────────────────────
	let engineCandidates = $state<Candidate[]>([]);
	let engineLoading = $state(false);
	let engineError = $state(false);
	// The engine itself cannot be used (EngineUnavailableError): shown with a
	// retry button. Distinct from engineNoMoves, which is a healthy engine
	// looking at a position without legal moves (checkmate / stalemate).
	let engineUnavailable = $state(false);
	let engineNoMoves = $state(false);
	// Bumped by the retry button (and by the automatic recovery below) so the
	// Engine effect runs again for the same position.
	let engineRetryToken = $state(0);
	let engineDepth = $state(0);
	let engineMaxDepth = $state(0);
	// True once a search has finished, if it actually reached
	// ENGINE_TARGET_DEPTH (as opposed to being cut off by the 3-minute
	// engine watchdog — see stockfish.ts). Only meaningful once
	// engineLoading is false; ignored while a search is still running.
	let engineCompleted = $state(true);

	// ── Masters state ─────────────────────────────────────────────────────────
	let mastersMoves = $state<MastersMove[]>([]);
	let mastersLoading = $state(false);
	let mastersError = $state(false);

	// ── Players state ─────────────────────────────────────────────────────────
	let playersMoves = $state<MastersMove[]>([]);
	let playersLoading = $state(false);
	let playersError = $state(false);
	// Evals (white's perspective) behind the coloring of the Players and
	// Masters tabs: the position on screen (the reference) and the position
	// reached by each move, keyed by SAN. Both are cleared whenever the
	// position, the list or the tab changes, so they only ever describe the
	// list on screen. Filled progressively by the effect below; a move with no
	// entry, or no reference yet, is simply not colored.
	// `moverIsWhite` is captured with the reference, from the same FEN, so the
	// two can never disagree during a position change.
	let parentEval = $state<{ ev: ChildEval; moverIsWhite: boolean } | null>(null);
	const childEvals = new SvelteMap<string, ChildEval>();
	let childEvalPending = $state(0);
	// Local override: null means "use the prop". Set when the user picks a bracket
	// in the dropdown; cleared when the prop catches up (after settings PATCH).
	let ratingOverride = $state<number | null>(null);
	let selectedRating = $derived(ratingOverride ?? playersRatingBracket);

	// Clear the override once the prop reflects the same value.
	$effect(() => {
		if (ratingOverride !== null && playersRatingBracket === ratingOverride) {
			ratingOverride = null;
		}
	});

	// ── Stars state ───────────────────────────────────────────────────────────
	let starsMoves = $state<MastersMove[]>([]);
	let starsLoading = $state(false);
	let starsError = $state(false);
	let starsPlayers = $state<{ slug: string; displayName: string; category: string | null }[]>([]);
	// Local override: null means "use the prop". Set when the user picks a player
	// in the dropdown; cleared when the prop catches up (after settings PATCH).
	let starsPlayerOverride = $state<string | null>(null);
	let selectedPlayer = $derived(
		starsPlayerOverride ?? starsPlayerSlug ?? starsPlayers[0]?.slug ?? ''
	);

	// Group players by category for the dropdown <optgroup> elements.
	const CATEGORY_ORDER = [
		{ key: 'legend', label: 'Chess Legends' },
		{ key: 'gm', label: 'Modern Super-GMs' },
		{ key: 'streamer', label: 'Streamers & YouTubers' },
		{ key: 'meme', label: 'Meme' }
	];
	let playerGroups = $derived.by(() => {
		const groups: { label: string; players: typeof starsPlayers }[] = [];
		for (const { key, label } of CATEGORY_ORDER) {
			const matched = starsPlayers.filter((p) => p.category === key);
			if (matched.length > 0) groups.push({ label, players: matched });
		}
		const uncategorized = starsPlayers.filter(
			(p) => !p.category || !CATEGORY_ORDER.some((c) => c.key === p.category)
		);
		if (uncategorized.length > 0) groups.push({ label: 'Other', players: uncategorized });
		return groups;
	});

	// Clear the override once the prop reflects the same value.
	$effect(() => {
		if (starsPlayerOverride !== null && starsPlayerSlug === starsPlayerOverride) {
			starsPlayerOverride = null;
		}
	});

	// Fetch available star players once on mount.
	$effect(() => {
		fetch('/api/stars/players')
			.then((res) => (res.ok ? res.json() : { players: [] }))
			.then((data) => {
				starsPlayers = data.players ?? [];
			})
			.catch(() => {
				starsPlayers = [];
			});
	});

	// ── Maia state (the rest, and the effect, are with the Maia section below) ─
	interface MaiaRow {
		san: string;
		uci: string;
		probability: number;
	}

	let maiaRows = $state<MaiaRow[]>([]);

	// ── Tab state ─────────────────────────────────────────────────────────────
	let activeTab = $state<TabId>('book');
	// Prevents auto-switch from overriding a deliberate user tab click.
	let userClickedTab = $state(false);

	function selectTab(tab: TabId) {
		activeTab = tab;
		userClickedTab = true;
	}

	// ── Active tab's SAN list (shared by candidates-changed + keyboard effects) ──
	let activeSans = $derived(
		activeTab === 'book'
			? bookCandidates.map((c) => c.san)
			: activeTab === 'masters'
				? mastersMoves.map((m) => m.san)
				: activeTab === 'stars'
					? starsMoves.map((m) => m.san)
					: activeTab === 'players'
						? playersMoves.map((m) => m.san)
						: activeTab === 'maia'
							? maiaRows.map((r) => r.san)
							: engineCandidates.map((c) => c.san)
	);

	// ── Tab bar scrolling ─────────────────────────────────────────────────────
	// Six tabs do not always fit the narrowest sidebar, so the bar scrolls
	// sideways as a safety net; keep the active tab (and its count, which
	// appears once loaded) in view. Scrolls the bar only, never the page.
	let tabBarEl = $state<HTMLDivElement | null>(null);
	$effect(() => {
		void activeTab;
		void activeSans.length;
		const bar = tabBarEl;
		const el = bar?.querySelector<HTMLElement>('.tab.active');
		if (!bar || !el) return;
		const left = el.offsetLeft;
		const right = left + el.offsetWidth;
		if (left < bar.scrollLeft) bar.scrollLeft = left;
		else if (right > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = right - bar.clientWidth;
	});

	// ── Notify parent when the visible candidate list changes ────────────────
	$effect(() => {
		onCandidatesChanged?.(activeSans);
	});

	// ── Notify parent when activeTab changes ──────────────────────────────────
	$effect(() => {
		onTabChanged?.(activeTab);
	});

	// ── Apply parent-requested tab switch ─────────────────────────────────────
	$effect(() => {
		if (requestedTab && requestedTab !== activeTab) {
			activeTab = requestedTab;
			userClickedTab = true;
		}
	});

	// ── Notify parent of top-line engine eval ─────────────────────────────────
	$effect(() => {
		const top = engineCandidates[0];
		onEvalChanged?.(top?.evalCp ?? null, top?.evalMate ?? null, engineLoading);
	});

	// ── Notify parent of all engine candidates (for live eval tracking) ──────
	$effect(() => {
		onEngineCandidatesChanged?.(
			engineCandidates.map((c) => ({ san: c.san, evalCp: c.evalCp, evalMate: c.evalMate }))
		);
	});

	// ── Keyboard highlight triggers hover arrow ───────────────────────────────
	$effect(() => {
		if (highlightedIndex === null || highlightedIndex === undefined) {
			return;
		}
		const san = activeSans[highlightedIndex] ?? null;
		onHoverMove?.(san);
	});

	// ── Book fetch — near-instant (local DB query) ────────────────────────────
	$effect(() => {
		const fen = currentFen;
		const controller = new AbortController();

		bookLoading = true;
		bookError = false;
		bookCandidates = [];
		// Reset user-click flag so auto-cascade can fire if the current tab is empty.
		userClickedTab = false;

		fetch('/api/stockfish', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ fen }),
			signal: controller.signal
		})
			.then((res) => {
				if (!res.ok) throw new Error('Book fetch failed');
				return res.json();
			})
			.then((data) => {
				bookCandidates = (data.candidates as Candidate[]).filter((c) => c.isBook);
				// Auto-switch to masters if no book moves and user hasn't clicked a tab.
				// Masters is now instant (local DB), so cascade: book → masters → engine.
				if (bookCandidates.length === 0 && activeTab === 'book' && !userClickedTab) {
					activeTab = 'masters';
				}
			})
			.catch((err) => {
				if (err.name !== 'AbortError') bookError = true;
			})
			.finally(() => {
				if (!controller.signal.aborted) bookLoading = false;
			});

		return () => {
			controller.abort();
		};
	});

	// Shows MultiPV lines (RAW, side to move) in the Engine tab, flipped to
	// white's perspective. Shared by a fresh search and a cache hit.
	function applyEngineLines(lines: MultiPvLine[], whiteMultiplier: 1 | -1): void {
		engineCandidates = lines.map((l) => ({
			san: l.moveSan ?? l.moveUci,
			uci: l.moveUci,
			evalCp: l.evalCp != null ? l.evalCp * whiteMultiplier : null,
			evalMate: l.evalMate != null ? l.evalMate * whiteMultiplier : null,
			isBook: false,
			annotation: null,
			openingName: null
		}));
		engineNoMoves = false;
	}

	// Retry after an engine failure. User-initiated only (see resetEngine).
	function retryEngine(): void {
		resetEngine();
		engineRetryToken++;
	}

	// If another surface restarted the engine (a scan or an analysis started
	// from the review page) while this tab was showing "not available", search
	// again instead of staying stale until the position changes.
	$effect(() => {
		// untrack: bumping the token reads it, and this effect must not depend on it.
		if (engineUnavailable && engineStatus.state === 'ready') untrack(() => engineRetryToken++);
	});

	// ── Engine — client-side Stockfish (WASM, depth-20 fixed, no server round-trip) ──
	// Runs entirely in the browser via $lib/client/stockfish — see that
	// module for the depth/watchdog/perspective rationale. `interactive:
	// true` lets a newer call (moving to another position) cancel an
	// older, still-running one instead of queueing behind it; a debounce
	// avoids firing a search for every position briefly passed through
	// while clicking through the tree.
	$effect(() => {
		const fen = currentFen;
		void engineRetryToken; // re-run on retry, for the same position
		let cancelled = false;

		// Same position as an earlier, finished search: show it at once, with
		// no debounce and no engine call. The search of the position just
		// left must still be stopped, or it would keep running to depth 20
		// and delay the Players / Masters coloring.
		const cachedLines = getCachedEngineLines(fen, ENGINE_LINES);
		if (cachedLines) {
			let multiplier: 1 | -1 | null = null;
			try {
				multiplier = new Chess(fen).turn() === 'w' ? 1 : -1;
			} catch {
				// Unusable FEN: take the normal path below, which reports it.
			}
			if (multiplier !== null) {
				cancelInteractiveSearches();
				engineError = false;
				engineUnavailable = false;
				engineDepth = ENGINE_TARGET_DEPTH;
				engineMaxDepth = ENGINE_TARGET_DEPTH;
				engineCompleted = true;
				applyEngineLines(cachedLines, multiplier);
				engineLoading = false;
				return;
			}
		}

		engineLoading = true;
		engineError = false;
		engineUnavailable = false;
		engineNoMoves = false;
		engineCandidates = [];
		engineDepth = 0;
		engineMaxDepth = ENGINE_TARGET_DEPTH;
		engineCompleted = true;

		const debounceTimer = setTimeout(() => {
			let whiteMultiplier: 1 | -1;
			try {
				whiteMultiplier = new Chess(fen).turn() === 'w' ? 1 : -1;
			} catch {
				engineError = true;
				engineLoading = false;
				return;
			}

			evaluatePositionMultiPv(
				fen,
				ENGINE_LINES,
				({ depth }) => {
					if (cancelled) return;
					engineDepth = depth;
				},
				true
			)
				.then((lines) => {
					if (cancelled) return;

					// Empty on checkmate/stalemate. (A call superseded before
					// ever reaching the engine also resolves empty, but by
					// then `cancelled` is already true for this closure — see
					// nextInteractiveRequestId in stockfish.ts — so that case
					// never reaches here.) The engine is fine in that case, so
					// this is not "unavailable"; an empty answer for a position
					// that does have legal moves is unexpected, hence an error.
					if (lines.length === 0) {
						if (new Chess(fen).moves().length === 0) engineNoMoves = true;
						else engineError = true;
						engineLoading = false;
						return;
					}

					applyEngineLines(lines, whiteMultiplier);
					engineCompleted = engineDepth >= ENGINE_TARGET_DEPTH;
					// Only a search that reached the target depth is reusable:
					// a cut-short one would be shown later as if it were complete.
					if (engineCompleted) cacheEngineLines(fen, ENGINE_LINES, lines);
					engineLoading = false;
				})
				.catch((err) => {
					if (cancelled) return;
					if (err instanceof EngineUnavailableError) engineUnavailable = true;
					else engineError = true;
					engineLoading = false;
				});
		}, ENGINE_DEBOUNCE_MS);

		return () => {
			cancelled = true;
			clearTimeout(debounceTimer);
		};
	});

	// ── Masters fetch — local Chessmont DB, instant response ─────────────────
	// Fetches move statistics from the local chessmont_moves table when the
	// Masters tab is active. No debounce or rate limiting needed — the query
	// hits the local PostgreSQL database directly.
	$effect(() => {
		const fen = currentFen;
		const tab = activeTab;

		// Not viewing Masters tab — reset state and do nothing.
		if (tab !== 'masters') {
			mastersMoves = [];
			mastersLoading = false;
			mastersError = false;
			return;
		}

		const controller = new AbortController();

		mastersLoading = true;
		mastersError = false;
		mastersMoves = [];

		fetch(`/api/masters?fen=${encodeURIComponent(fen)}`, {
			signal: controller.signal
		})
			.then((res) => {
				if (!res.ok) throw new Error('Masters fetch failed');
				return res.json();
			})
			.then((data) => {
				mastersMoves = data.moves ?? [];
				// Auto-cascade to stars if masters also empty and user hasn't clicked.
				if (mastersMoves.length === 0 && !userClickedTab) {
					activeTab = 'stars';
				}
			})
			.catch((err) => {
				if (err.name !== 'AbortError') mastersError = true;
			})
			.finally(() => {
				if (!controller.signal.aborted) mastersLoading = false;
			});

		return () => {
			controller.abort();
		};
	});

	// ── Players fetch — local Lichess DB, instant response ───────────────────
	// Fetches move statistics from the local lichess_moves table when the
	// Players tab is active. Re-fetches when the rating bracket changes.
	$effect(() => {
		const fen = currentFen;
		const tab = activeTab;
		const rating = selectedRating;

		// Not viewing Players tab — reset state and do nothing.
		if (tab !== 'players') {
			playersMoves = [];
			playersLoading = false;
			playersError = false;
			return;
		}

		const controller = new AbortController();

		playersLoading = true;
		playersError = false;
		playersMoves = [];

		fetch(`/api/players?fen=${encodeURIComponent(fen)}&rating=${rating}`, {
			signal: controller.signal
		})
			.then((res) => {
				if (!res.ok) throw new Error('Players fetch failed');
				return res.json();
			})
			.then((data) => {
				playersMoves = data.moves ?? [];
				// Auto-cascade to Maia if players also empty and user hasn't clicked.
				// Maia always has an answer, so the cascade stops there (it only
				// continues to Engine when Maia is unavailable, see the Maia effect).
				if (playersMoves.length === 0 && !userClickedTab) {
					activeTab = 'maia';
				}
			})
			.catch((err) => {
				if (err.name !== 'AbortError') playersError = true;
			})
			.finally(() => {
				if (!controller.signal.aborted) playersLoading = false;
			});

		return () => {
			controller.abort();
		};
	});

	// ── Maia — client-side human-like move prediction ────────────────────────
	// Runs in the browser via $lib/client/maia (model and WASM served from this
	// origin, see that module). The list is a PREDICTION of what a player of
	// the selected Elo is likely to play, not observed frequencies: it is never
	// merged into the Players / Masters statistics or their coloring.
	const MAIA_MIN_PROBABILITY = 0.01;
	const MAIA_MIN_ROWS = 3;
	const MAIA_MAX_ROWS = 8;
	// Presets offered by the selector. maia3-js accepts 0 to 5000; this is a
	// product choice of a sensible window, not a verified reliability range.
	const MAIA_ELO_OPTIONS = Array.from({ length: 13 }, (_, i) => 1000 + i * 100);

	// Probability mass of the legal moves that are not listed.
	let maiaOther = $state(0);
	let maiaLoading = $state(false);
	// The model cannot be used (see MaiaUnavailableError): shown with a retry
	// button. Distinct from an empty list, which Maia never returns for a
	// position that has a legal move.
	let maiaUnavailable = $state(false);
	// Bumped by the retry button so the effect runs again for the same position.
	let maiaRetryToken = $state(0);
	// Local override: null means "use the prop". Set when the user picks an Elo
	// in the dropdown; cleared when the prop catches up (after settings PATCH).
	let maiaEloOverride = $state<number | null>(null);
	let selectedMaiaElo = $derived(maiaEloOverride ?? maiaElo);

	$effect(() => {
		if (maiaEloOverride !== null && maiaElo === maiaEloOverride) {
			maiaEloOverride = null;
		}
	});

	// Retry after a Maia failure. User-initiated only (see resetMaia).
	function retryMaia(): void {
		resetMaia();
		maiaRetryToken++;
	}

	function uciToSan(fen: string, uci: string): string | null {
		try {
			const move = new Chess(fen).move({
				from: uci.slice(0, 2),
				to: uci.slice(2, 4),
				promotion: uci.length > 4 ? uci[4] : undefined
			});
			return move.san;
		} catch {
			return null;
		}
	}

	$effect(() => {
		const fen = currentFen;
		const tab = activeTab;
		const elo = selectedMaiaElo;
		const prior = priorFens;
		void maiaRetryToken; // re-run on retry, for the same position

		// Not viewing Maia tab — reset state and do nothing (nothing is loaded
		// or downloaded until the tab is first shown).
		if (tab !== 'maia') {
			maiaRows = [];
			maiaOther = 0;
			maiaLoading = false;
			maiaUnavailable = false;
			return;
		}

		const controller = new AbortController();

		maiaLoading = true;
		maiaUnavailable = false;
		maiaRows = [];
		maiaOther = 0;

		// topK 0: policy only. The per-move WDL costs one extra forward pass per
		// candidate and this tab does not show it.
		predictMaiaMoves({
			fen,
			selfElo: elo,
			priorFens: prior,
			topK: 0,
			signal: controller.signal
		})
			.then((prediction) => {
				const rows: MaiaRow[] = [];
				let shown = 0;
				for (const m of prediction.moves) {
					if (rows.length >= MAIA_MAX_ROWS) break;
					if (rows.length >= MAIA_MIN_ROWS && m.probability < MAIA_MIN_PROBABILITY) break;
					const san = uciToSan(fen, m.uci);
					if (san === null) continue;
					rows.push({ san, uci: m.uci, probability: m.probability });
					shown += m.probability;
				}
				maiaRows = rows;
				maiaOther = Math.max(0, 1 - shown);
			})
			.catch((err) => {
				if (err?.name === 'AbortError') return;
				// A position with no legal move (checkmate / stalemate): nothing to list.
				if (err instanceof RangeError) return;
				maiaUnavailable = true;
				// Maia is the end of the automatic cascade only while it works: when it
				// is unavailable, carry on to Engine (unless the user chose this tab).
				if (!userClickedTab) activeTab = 'engine';
			})
			.finally(() => {
				if (!controller.signal.aborted) maiaLoading = false;
			});

		return () => {
			controller.abort();
		};
	});

	// Colors the Players and Masters tab rows: evaluates the current position
	// and the positions reached by its most played moves, on the client (see
	// $lib/client/playerEvals for the priority and selection rules, identical
	// for both tabs). Restarts whenever the position, the loaded list or the
	// tab changes; the cleanup stops the running search.
	$effect(() => {
		const fen = currentFen;
		const tab = activeTab;
		const moverIsWhite = fen.split(' ')[1] !== 'b';

		parentEval = null;
		childEvals.clear();
		childEvalPending = 0;
		if (tab !== 'players' && tab !== 'masters' && tab !== 'maia') return;

		// Players and Masters pick the most played moves, Maia the most probable
		// ones (same budget, see evalSelection.ts). Only the active tab's state
		// is read, so the effect does not rerun for the other tabs' updates.
		const loading =
			tab === 'players' ? playersLoading : tab === 'masters' ? mastersLoading : maiaLoading;
		if (loading) return;
		const sans =
			tab === 'maia'
				? selectMaiaMovesToEvaluate(maiaRows)
				: selectMovesToEvaluate(tab === 'players' ? playersMoves : mastersMoves);
		if (sans.length === 0) return;

		let cancelled = false;
		childEvalPending = sans.length;

		const timer = setTimeout(() => {
			evaluateChildren(fen, sans, {
				isCancelled: () => cancelled,
				onParentEval: (ev) => {
					if (cancelled) return;
					parentEval = { ev, moverIsWhite };
				},
				onEval: (san, ev) => {
					if (cancelled) return;
					childEvals.set(san, ev);
					childEvalPending = Math.max(0, childEvalPending - 1);
				}
			}).finally(() => {
				// Done, or gave up on some moves: nothing more is coming.
				if (!cancelled) childEvalPending = 0;
			});
		}, CHILD_EVAL_DEBOUNCE_MS);

		return () => {
			cancelled = true;
			clearTimeout(timer);
			cancelChildEvals();
		};
	});

	// ── Stars fetch — local celebrity DB, instant response ───────────────────
	// Fetches move statistics for a specific famous player when the Stars tab
	// is active. Re-fetches when the selected player changes.
	$effect(() => {
		const fen = currentFen;
		const tab = activeTab;
		const player = selectedPlayer;

		// Not viewing Stars tab — reset state and do nothing.
		if (tab !== 'stars') {
			starsMoves = [];
			starsLoading = false;
			starsError = false;
			return;
		}

		// No player selected (empty database) — show empty state.
		if (!player) {
			starsMoves = [];
			starsLoading = false;
			starsError = false;
			return;
		}

		const controller = new AbortController();

		starsLoading = true;
		starsError = false;
		starsMoves = [];

		fetch(`/api/stars?fen=${encodeURIComponent(fen)}&player=${encodeURIComponent(player)}`, {
			signal: controller.signal
		})
			.then((res) => {
				if (!res.ok) throw new Error('Stars fetch failed');
				return res.json();
			})
			.then((data) => {
				starsMoves = data.moves ?? [];
				// Auto-cascade to players if stars also empty and user hasn't clicked.
				if (starsMoves.length === 0 && !userClickedTab) {
					activeTab = 'players';
				}
			})
			.catch((err) => {
				if (err.name !== 'AbortError') starsError = true;
			})
			.finally(() => {
				if (!controller.signal.aborted) starsLoading = false;
			});

		return () => {
			controller.abort();
		};
	});

	// ── Eval formatting (Engine tab only) ─────────────────────────────────────
	// cp and mate arrive from the server as White's perspective; we flip the
	// sign for Black players so that positive always means "good for me".
	function formatEval(cp: number | null, mate: number | null): string {
		if (mate !== null) {
			const playerMate = playerColor === 'BLACK' ? -mate : mate;
			return playerMate > 0 ? `#${playerMate}` : `-#${Math.abs(playerMate)}`;
		}
		if (cp === null) return '';
		const playerCp = playerColor === 'BLACK' ? -cp : cp;
		const pawns = playerCp / 100;
		return (pawns >= 0 ? '+' : '') + pawns.toFixed(2);
	}

	function evalColorClass(cp: number | null, mate: number | null): string {
		if (mate !== null) {
			const playerMate = playerColor === 'BLACK' ? -mate : mate;
			return playerMate > 0 ? 'eval-white' : 'eval-black';
		}
		if (cp === null) return '';
		const playerCp = playerColor === 'BLACK' ? -cp : cp;
		if (playerCp > 60) return 'eval-white';
		if (playerCp < -60) return 'eval-black';
		return 'eval-equal';
	}

	// ── Players and Masters tabs — background coloring by centipawn loss ─────
	// Converts a (cp, mate) pair, in white's perspective, into one comparable
	// number from the point of view of the side that plays the move (higher =
	// better for them), so mate scores and cp scores can be ranked against
	// each other. Mates are pushed far outside the cp range so "mate for the
	// mover" always outranks any cp score and "mate against the mover" always
	// underranks any cp score.
	function moverScore(
		cp: number | null,
		mate: number | null,
		moverIsWhite: boolean
	): number | null {
		if (mate !== null) {
			const moverMate = moverIsWhite ? mate : -mate;
			return moverMate > 0 ? 100_000 - moverMate : -100_000 - moverMate;
		}
		if (cp === null) return null;
		return moverIsWhite ? cp : -cp;
	}

	// Background tint for a Players-, Masters- or Maia-tab move, by how much
	// the move costs the side that plays it compared with the position before
	// the move: <20cp good, 20-50cp neutral, >50cp bad. The reference is the
	// eval of the position itself, not the other moves of the list, so a move
	// has the same color in every tab. A negative loss can only come from
	// search noise between the position and its moves, and counts as no loss.
	// Null for rows outside those tabs, before the reference is known, and for
	// moves not (yet) evaluated.
	interface MoveEvalInfo {
		cls: 'move-eval-good' | 'move-eval-neutral' | 'move-eval-bad';
		/** Centipawns the move costs its player (0 if none). Meaningless when `mate`. */
		lossCp: number;
		/** A forced mate is involved before or after the move: the cp figure would be meaningless. */
		mate: boolean;
	}

	function moveEvalInfo(san: string): MoveEvalInfo | null {
		if (
			(activeTab !== 'players' && activeTab !== 'masters' && activeTab !== 'maia') ||
			parentEval === null
		) {
			return null;
		}
		const ev = childEvals.get(san);
		if (!ev) return null;
		const { moverIsWhite } = parentEval;
		const before = moverScore(parentEval.ev.evalCp, parentEval.ev.evalMate, moverIsWhite);
		const after = moverScore(ev.evalCp, ev.evalMate, moverIsWhite);
		if (before === null || after === null) return null;
		const loss = Math.max(0, before - after);
		const cls = loss < 20 ? 'move-eval-good' : loss < 50 ? 'move-eval-neutral' : 'move-eval-bad';
		return {
			cls,
			lossCp: loss,
			mate: parentEval.ev.evalMate !== null || ev.evalMate !== null
		};
	}

	function moveEvalBgClass(m: { san: string }): string {
		return moveEvalInfo(m.san)?.cls ?? '';
	}

	// Tooltip of a Maia row: the predicted probability, then what the move
	// costs once its evaluation is in.
	function maiaRowTitle(r: MaiaRow): string {
		const pct = `${(r.probability * 100).toFixed(1)}%`;
		const info = moveEvalInfo(r.san);
		if (info === null) return pct;
		return info.mate
			? `${pct} · forced mate involved`
			: `${pct} · costs ${Math.round(info.lossCp)} cp`;
	}

	// ── Scroll-into-view for keyboard navigation ─────────────────────────
	let listEl = $state<HTMLDivElement | null>(null);

	$effect(() => {
		if (highlightedIndex == null || !listEl) return;
		const row = listEl.children[highlightedIndex] as HTMLElement | undefined;
		row?.scrollIntoView({ block: 'nearest' });
	});

	// The subtitle shown below a book move — opening name takes priority.
	function bookSubtitle(c: Candidate): string | null {
		return c.openingName ?? c.annotation ?? null;
	}

	// Format game count with locale separators (e.g. 1,234).
	function formatCount(n: number): string {
		return n.toLocaleString();
	}
</script>

<div class="section">
	<!-- Tab bar -->
	<div class="tab-bar" bind:this={tabBarEl}>
		<button
			class="tab"
			class:active={activeTab === 'book'}
			onclick={() => selectTab('book')}
			type="button"
		>
			Book{#if activeTab === 'book' && !bookLoading && bookCandidates.length > 0}<span
					class="tab-count">({bookCandidates.length})</span
				>{/if}
		</button>
		<button
			class="tab"
			class:active={activeTab === 'masters'}
			onclick={() => selectTab('masters')}
			type="button"
		>
			Masters{#if activeTab === 'masters' && !mastersLoading && mastersMoves.length > 0}<span
					class="tab-count">({mastersMoves.length})</span
				>{/if}
		</button>
		<button
			class="tab"
			class:active={activeTab === 'stars'}
			onclick={() => selectTab('stars')}
			type="button"
		>
			Stars{#if activeTab === 'stars' && !starsLoading && starsMoves.length > 0}<span
					class="tab-count">({starsMoves.length})</span
				>{/if}
		</button>
		<button
			class="tab"
			class:active={activeTab === 'players'}
			onclick={() => selectTab('players')}
			type="button"
		>
			Players{#if activeTab === 'players' && !playersLoading && playersMoves.length > 0}<span
					class="tab-count">({playersMoves.length})</span
				>{/if}
		</button>
		<button
			class="tab"
			class:active={activeTab === 'maia'}
			onclick={() => selectTab('maia')}
			type="button"
		>
			Maia{#if activeTab === 'maia' && !maiaLoading && maiaRows.length > 0}<span class="tab-count"
					>({maiaRows.length})</span
				>{/if}
		</button>
		<button
			class="tab"
			class:active={activeTab === 'engine'}
			onclick={() => selectTab('engine')}
			type="button"
		>
			Engine{#if activeTab === 'engine' && !engineLoading && engineCandidates.length > 0}<span
					class="tab-count">({engineCandidates.length})</span
				>{/if}
		</button>
	</div>

	<!-- Shared WDL move row used by Masters, Stars, and Players tabs -->
	{#snippet wdlRow(m: MastersMove, idx: number)}
		{@const winPct = m.totalGames > 0 ? (m.white / m.totalGames) * 100 : 0}
		{@const drawPct = m.totalGames > 0 ? (m.draws / m.totalGames) * 100 : 0}
		{@const lossPct = m.totalGames > 0 ? (m.black / m.totalGames) * 100 : 0}
		<button
			class="candidate-row"
			class:candidate-highlighted={highlightedIndex === idx}
			class:move-eval-good={moveEvalBgClass(m) === 'move-eval-good'}
			class:move-eval-neutral={moveEvalBgClass(m) === 'move-eval-neutral'}
			class:move-eval-bad={moveEvalBgClass(m) === 'move-eval-bad'}
			onclick={() => onSelectMove(m.san)}
			onmouseenter={() => onHoverMove?.(m.san)}
			onmouseleave={() => onHoverMove?.(null)}
			{disabled}
		>
			<div class="candidate-main">
				<span class="candidate-san">{m.san}</span>
				<span
					class="wdl-bar-inline"
					title="{winPct.toFixed(1)}% W / {drawPct.toFixed(1)}% D / {lossPct.toFixed(1)}% L"
				>
					<span class="wdl-white" style="width: {winPct}%"></span>
					<span class="wdl-draw" style="width: {drawPct}%"></span>
					<span class="wdl-black" style="width: {lossPct}%"></span>
				</span>
				<span class="masters-games">{formatCount(m.totalGames)}</span>
			</div>
			<div class="wdl-labels">
				<span class="wdl-label-white">{winPct.toFixed(0)}%</span>
				<span class="wdl-label-draw">{drawPct.toFixed(0)}%</span>
				<span class="wdl-label-black">{lossPct.toFixed(0)}%</span>
			</div>
		</button>
	{/snippet}

	<!-- ── Book tab content ─────────────────────────────────────────────────── -->
	{#if activeTab === 'book'}
		{#if bookLoading}
			<div class="loading">Loading book…</div>
		{:else if bookError}
			<p class="empty-hint">Could not load book moves.</p>
		{:else if bookCandidates.length === 0}
			<p class="empty-hint">No book moves at this position.</p>
		{:else}
			<div class="candidate-list" bind:this={listEl}>
				{#each bookCandidates as c, idx (c.uci)}
					<button
						class="candidate-row"
						class:candidate-highlighted={highlightedIndex === idx}
						onclick={() => onSelectMove(c.san)}
						onmouseenter={() => onHoverMove?.(c.san)}
						onmouseleave={() => onHoverMove?.(null)}
						{disabled}
					>
						<div class="candidate-main">
							<span class="candidate-san">{c.san}</span>
							{#if bookSubtitle(c)}
								<span class="opening-name" title={bookSubtitle(c)}>{bookSubtitle(c)}</span>
							{:else}
								<span class="spacer"></span>
							{/if}
							{#if c.evalMate !== null || c.evalCp !== null}
								<span class="eval {evalColorClass(c.evalCp, c.evalMate)}">
									{formatEval(c.evalCp, c.evalMate)}
								</span>
							{/if}
						</div>
					</button>
				{/each}
			</div>
		{/if}

		<!-- ── Masters tab content ───────────────────────────────────────────── -->
	{:else if activeTab === 'masters'}
		{#if mastersLoading}
			<div class="loading">Loading masters…</div>
		{:else if mastersError}
			<p class="empty-hint">Masters database unavailable.</p>
		{:else if mastersMoves.length === 0}
			<p class="empty-hint">No master games from this position.</p>
		{:else}
			<div class="candidate-list" bind:this={listEl}>
				{#each mastersMoves as m, idx (m.san)}
					{@render wdlRow(m, idx)}
				{/each}
			</div>
			{#if childEvalPending > 0}
				<p class="eval-pending">Evaluating moves…</p>
			{/if}
		{/if}

		<!-- ── Stars tab content ─────────────────────────────────────────────── -->
	{:else if activeTab === 'stars'}
		{#if starsPlayers.length > 0}
			<div class="rating-selector">
				<select
					value={selectedPlayer}
					onchange={(e) => {
						const val = e.currentTarget.value;
						starsPlayerOverride = val;
						onStarsSettingsChanged?.(val);
					}}
				>
					{#each playerGroups as group (group.label)}
						<optgroup label={group.label}>
							{#each group.players as p (p.slug)}
								<option value={p.slug}>{p.displayName}</option>
							{/each}
						</optgroup>
					{/each}
				</select>
			</div>
		{/if}
		{#if starsLoading}
			<div class="loading">Loading stars…</div>
		{:else if starsError}
			<p class="empty-hint">Stars database unavailable.</p>
		{:else if starsPlayers.length === 0}
			<p class="empty-hint">No player data imported yet.</p>
		{:else if starsMoves.length === 0}
			<p class="empty-hint">No games from this player at this position.</p>
		{:else}
			<div class="candidate-list" bind:this={listEl}>
				{#each starsMoves as m, idx (m.san)}
					{@render wdlRow(m, idx)}
				{/each}
			</div>
		{/if}

		<!-- ── Players tab content ───────────────────────────────────────────── -->
	{:else if activeTab === 'players'}
		<div class="rating-selector">
			<select
				value={selectedRating}
				onchange={(e) => {
					const val = parseInt(e.currentTarget.value, 10);
					ratingOverride = val;
					onPlayersSettingsChanged?.(val);
				}}
			>
				{#each RATING_BRACKETS as bracket (bracket.id)}
					<option value={bracket.id}>{bracket.label}</option>
				{/each}
			</select>
		</div>
		{#if playersLoading}
			<div class="loading">Loading players…</div>
		{:else if playersError}
			<p class="empty-hint">Players database unavailable.</p>
		{:else if playersMoves.length === 0}
			<p class="empty-hint">No player games from this position.</p>
		{:else}
			<div class="candidate-list" bind:this={listEl}>
				{#each playersMoves as m, idx (m.san)}
					{@render wdlRow(m, idx)}
				{/each}
			</div>
			{#if childEvalPending > 0}
				<p class="eval-pending">Evaluating moves…</p>
			{/if}
		{/if}

		<!-- ── Maia tab content ──────────────────────────────────────────────── -->
	{:else if activeTab === 'maia'}
		<div class="rating-selector">
			<select
				value={selectedMaiaElo}
				onchange={(e) => {
					const val = parseInt(e.currentTarget.value, 10);
					maiaEloOverride = val;
					onMaiaSettingsChanged?.(val);
				}}
			>
				{#each MAIA_ELO_OPTIONS as elo (elo)}
					<option value={elo}>Elo {elo}</option>
				{/each}
			</select>
		</div>
		{#if maiaUnavailable}
			<p class="empty-hint">Maia model is not available.</p>
			<button class="retry-btn" type="button" onclick={retryMaia}>Retry</button>
		{:else if maiaLoading}
			<div class="loading">
				{maiaStatus.state === 'loading' ? 'Loading Maia model…' : 'Predicting…'}
			</div>
		{:else if maiaRows.length === 0}
			<p class="empty-hint">No legal moves in this position.</p>
		{:else}
			<div class="candidate-list" bind:this={listEl}>
				{#each maiaRows as r, idx (r.uci)}
					<button
						class="candidate-row"
						class:candidate-highlighted={highlightedIndex === idx}
						class:move-eval-good={moveEvalBgClass(r) === 'move-eval-good'}
						class:move-eval-neutral={moveEvalBgClass(r) === 'move-eval-neutral'}
						class:move-eval-bad={moveEvalBgClass(r) === 'move-eval-bad'}
						title={maiaRowTitle(r)}
						onclick={() => onSelectMove(r.san)}
						onmouseenter={() => onHoverMove?.(r.san)}
						onmouseleave={() => onHoverMove?.(null)}
						{disabled}
					>
						<div class="candidate-main">
							<span class="candidate-san">{r.san}</span>
							<span class="maia-bar">
								<span class="maia-bar-fill" style="width: {r.probability * 100}%"></span>
							</span>
							<span class="maia-pct"
								>{(r.probability * 100).toFixed(r.probability < 0.1 ? 1 : 0)}%</span
							>
						</div>
					</button>
				{/each}
			</div>
			{#if childEvalPending > 0}
				<p class="eval-pending">Evaluating moves…</p>
			{/if}
			<div class="maia-note">
				Predicted by Maia, Elo ~{selectedMaiaElo}
				{#if maiaOther >= 0.005}· other moves {(maiaOther * 100).toFixed(0)}%{/if}
			</div>
		{/if}

		<!-- ── Engine tab content ────────────────────────────────────────────── -->
	{:else if engineError}
		<p class="empty-hint">Could not load engine suggestions.</p>
	{:else if engineUnavailable}
		<p class="empty-hint">Stockfish engine is not available.</p>
		<button class="retry-btn" type="button" onclick={retryEngine}>Retry</button>
	{:else if engineNoMoves}
		<p class="empty-hint">No legal moves in this position.</p>
	{:else if engineLoading && engineCandidates.length === 0}
		<div class="loading">Analysing…</div>
	{:else if !engineLoading && engineCandidates.length === 0}
		<p class="empty-hint">No engine suggestions available.</p>
	{:else}
		<div class="candidate-list" bind:this={listEl}>
			{#each engineCandidates as c, idx (c.uci)}
				<button
					class="candidate-row"
					class:candidate-highlighted={highlightedIndex === idx}
					onclick={() => onSelectMove(c.san)}
					onmouseenter={() => onHoverMove?.(c.san)}
					onmouseleave={() => onHoverMove?.(null)}
					{disabled}
				>
					<div class="candidate-main">
						<span class="candidate-san">{c.san}</span>
						<span class="spacer"></span>
						{#if c.evalMate !== null || c.evalCp !== null}
							<span class="eval {evalColorClass(c.evalCp, c.evalMate)}">
								{formatEval(c.evalCp, c.evalMate)}
							</span>
						{/if}
					</div>
				</button>
			{/each}
		</div>
		{#if engineDepth > 0}
			<div
				class="depth-indicator"
				class:depth-indicator-truncated={!engineLoading && !engineCompleted}
			>
				depth {engineDepth} / {engineMaxDepth}
				{#if !engineLoading && !engineCompleted}(cut short){/if}
			</div>
		{/if}
	{/if}
</div>

<style>
	/* ── Section wrapper ─────────────────────────────────────────────────────── */

	.section {
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}

	/* ── Tab bar ─────────────────────────────────────────────────────────────── */

	.tab-bar {
		position: relative; /* offsetParent of the tabs, for scrolling the active one into view */
		display: flex;
		gap: 0;
		/* Six tabs can exceed the narrowest sidebars: scroll sideways instead of
		   truncating labels. The bottom rule is an inset shadow rather than a
		   border so the tabs' own underline needs no negative margin, which
		   would be clipped by this scroll container. */
		overflow-x: auto;
		scrollbar-width: none;
		box-shadow: inset 0 -1px 0 var(--color-border);
	}

	.tab-bar::-webkit-scrollbar {
		display: none;
	}

	.tab {
		flex: 0 0 auto;
		display: flex;
		align-items: baseline;
		gap: 4px;
		padding: var(--space-2) 7px;
		background: none;
		border: none;
		border-bottom: 2px solid transparent;
		color: var(--color-text-muted);
		font-family: var(--font-body);
		font-size: 12px;
		font-weight: 500;
		cursor: pointer;
		white-space: nowrap;
		transition:
			color var(--dur-fast) var(--ease-snap),
			border-color var(--dur-fast) var(--ease-snap);
	}

	/* The count of the active tab sits outside the label so it can never push
	   the label into truncation. */
	.tab-count {
		font-weight: 400;
		opacity: 0.8;
	}

	.tab:hover:not(:disabled) {
		color: var(--color-text-secondary);
	}

	.tab.active {
		color: var(--color-accent);
		border-bottom-color: var(--color-accent);
	}

	.tab:disabled {
		color: rgba(82, 82, 106, 0.4);
		cursor: default;
	}

	/* ── Loading / empty states ──────────────────────────────────────────────── */

	.loading {
		font-size: 12px;
		color: var(--color-text-muted);
		font-style: italic;
	}

	.eval-pending {
		margin: 0.25rem 0 0;
		font-size: 0.75rem;
		opacity: 0.6;
	}

	.empty-hint {
		font-size: 12px;
		color: var(--color-text-muted);
		font-style: italic;
		margin: 0;
	}

	.retry-btn {
		margin-top: 6px;
		align-self: flex-start;
		font-size: 12px;
		padding: 3px 10px;
		cursor: pointer;
		color: inherit;
		background: transparent;
		border: 1px solid var(--color-border);
		border-radius: 4px;
	}

	/* ── Candidate list ──────────────────────────────────────────────────────── */

	.candidate-list {
		display: flex;
		flex-direction: column;
		gap: 2px;
		max-height: 180px;
		overflow-y: auto;
		scrollbar-width: thin;
		scrollbar-color: var(--color-border) transparent;
	}

	.candidate-row {
		display: flex;
		flex-direction: column;
		gap: 2px;
		width: 100%;
		padding: var(--space-2) var(--space-3);
		background: var(--color-surface-alt);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		color: var(--color-text-secondary);
		font-family: var(--font-body);
		font-size: 13px;
		cursor: pointer;
		text-align: left;
		transition:
			border-color var(--dur-fast) var(--ease-snap),
			background var(--dur-fast) var(--ease-snap);
	}

	.candidate-row:hover:not(:disabled),
	.candidate-row.candidate-highlighted:not(:disabled) {
		border-color: var(--color-accent-dim);
		background: rgba(30, 30, 53, 0.8);
		box-shadow: var(--glow-accent);
	}

	.candidate-row:disabled {
		opacity: 0.4;
		cursor: default;
	}

	/* ── Players, Masters and Maia tabs — background tint by centipawn loss ─── */
	/* Subtle tint + left border so the WDL / probability bar stays legible. */

	.move-eval-good {
		background: rgba(63, 176, 110, 0.12);
		border-left: 3px solid var(--color-eval-good);
	}

	.move-eval-neutral {
		background: rgba(212, 168, 67, 0.1);
		border-left: 3px solid var(--color-eval-inaccuracy);
	}

	.move-eval-bad {
		background: rgba(224, 84, 84, 0.12);
		border-left: 3px solid var(--color-eval-blunder);
	}

	.candidate-main {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		width: 100%;
	}

	.candidate-san {
		font-weight: 600;
		color: var(--color-text-primary);
		min-width: 2.5rem;
	}

	.spacer {
		flex: 1;
	}

	.eval {
		font-size: 12px;
		font-weight: 600;
		font-variant-numeric: tabular-nums;
		flex-shrink: 0;
	}

	.eval-white {
		color: var(--color-success);
	}

	.eval-black {
		color: var(--color-danger);
	}

	.eval-equal {
		color: var(--color-text-muted);
	}

	.opening-name {
		flex: 1;
		min-width: 0;
		font-size: 11px;
		color: var(--color-text-muted);
		font-style: italic;
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	/* ── Rating bracket selector (Players tab) ──────────────────────────────── */

	.rating-selector {
		display: flex;
		align-items: center;
	}

	.rating-selector select {
		width: 100%;
		padding: var(--space-1) var(--space-2);
		background: var(--color-surface-alt);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		color: var(--color-text-secondary);
		font-family: var(--font-body);
		font-size: 12px;
		cursor: pointer;
	}

	/* ── Masters / Players tab — stats and W/D/L bar ─────────────────────────── */

	.masters-games {
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
		flex-shrink: 0;
	}

	.wdl-bar-inline {
		flex: 1;
		display: flex;
		height: 6px;
		border-radius: 3px;
		overflow: hidden;
		min-width: 0;
	}

	.wdl-white {
		background: var(--color-success);
	}

	.wdl-draw {
		background: var(--color-text-muted);
	}

	.wdl-black {
		background: var(--color-danger);
	}

	.wdl-labels {
		display: flex;
		justify-content: space-between;
		font-size: 10px;
		font-variant-numeric: tabular-nums;
	}

	.wdl-label-white {
		color: var(--color-success);
	}

	.wdl-label-draw {
		color: var(--color-text-muted);
	}

	.wdl-label-black {
		color: var(--color-danger);
	}

	/* ── Depth indicator (shown during progressive engine analysis) ────────── */

	.depth-indicator {
		font-size: 10px;
		color: var(--color-text-muted);
		text-align: right;
		font-variant-numeric: tabular-nums;
		padding-right: var(--space-2);
	}

	/* Search ended before reaching depth 20 (3-minute engine watchdog) —
	   make that visible instead of silently showing a partial result. */
	.depth-indicator-truncated {
		color: var(--color-danger);
	}

	/* ── Maia tab — probability bar ──────────────────────────────────────────── */

	.maia-bar {
		flex: 1;
		align-self: center;
		height: 6px;
		background: var(--color-border);
		border-radius: 3px;
		overflow: hidden;
	}

	.maia-bar-fill {
		display: block;
		height: 100%;
		background: var(--color-accent);
	}

	.maia-pct {
		min-width: 4ch;
		text-align: right;
		font-size: 11px;
		font-variant-numeric: tabular-nums;
		color: var(--color-text-muted);
	}

	.maia-note {
		font-size: 11px;
		color: var(--color-text-muted);
	}

	/* ── Mobile compact mode ── --bp-md */
	@media (max-width: 767px) {
		.tab {
			min-height: 44px;
			padding: var(--space-3);
			font-size: 13px;
		}

		.candidate-row {
			min-height: 44px;
			padding: var(--space-3);
		}

		.candidate-list {
			display: grid;
			grid-template-columns: 1fr 1fr;
			max-height: 180px;
		}

		.opening-name {
			display: none;
		}
	}

	/* ── Small phones (< 480px) ── --bp-sm */
	@media (max-width: 479px) {
		.tab {
			font-size: 11px;
			padding: var(--space-2) var(--space-1);
			white-space: nowrap;
		}
	}
</style>
