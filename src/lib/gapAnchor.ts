// Parsing of the dashboard "below this position" Gap Finder filter.
//
// The ?from= URL parameter holds either a FEN (set by the opening-name
// autocomplete) or a free-text move list such as "e4 e5 Nc3 Nf6 f4" or
// "1. e4 e5 2. Nc3 Nf6 3. f4". Both resolve to a 4-field normalized FEN, so the
// filter works on positions and not on move order (transpositions included).

import { Chess } from 'chess.js';
import { fenKey, toFullFen } from '#lib/fen.js';

export type AnchorParse =
	| {
			ok: true;
			fen: string;
			line: string | null; // comma-separated SAN when typed as moves
	  }
	| { ok: false; message: string };

const MAX_INPUT_LENGTH = 400;
const MAX_PLIES = 80;
const FEN_PLACEMENT = /^[1-8pnbrqkPNBRQK/]+$/;

export function parseAnchorInput(raw: string): AnchorParse {
	const input = raw.trim();
	if (input.length === 0) return { ok: false, message: 'Enter an opening name, moves or a FEN.' };
	if (input.length > MAX_INPUT_LENGTH) return { ok: false, message: 'Input is too long.' };

	// FEN: the only input form containing a slash.
	if (input.includes('/')) {
		const parts = input.split(/\s+/);
		if (
			parts.length < 4 ||
			parts.length > 6 ||
			!FEN_PLACEMENT.test(parts[0]) ||
			(parts[1] !== 'w' && parts[1] !== 'b')
		) {
			return { ok: false, message: 'Invalid FEN.' };
		}
		try {
			const chess = new Chess(toFullFen(parts.join(' ')));
			return { ok: true, fen: fenKey(chess.fen()), line: null };
		} catch {
			return { ok: false, message: 'Invalid FEN.' };
		}
	}

	// Move list in SAN, with or without move numbers, separated by spaces or commas.
	const tokens = input
		.replace(/\d+\.{1,3}/g, ' ')
		.split(/[\s,]+/)
		.filter(Boolean);
	if (tokens.length === 0) return { ok: false, message: 'Enter an opening name, moves or a FEN.' };
	if (tokens.length > MAX_PLIES) return { ok: false, message: 'Too many moves.' };

	const chess = new Chess();
	const played: string[] = [];
	for (const token of tokens) {
		try {
			const move = chess.move(token);
			played.push(move.san);
		} catch {
			return {
				ok: false,
				message: `Illegal or unreadable move "${token}" at ply ${played.length + 1}.`
			};
		}
	}
	return { ok: true, fen: fenKey(chess.fen()), line: played.join(',') };
}
