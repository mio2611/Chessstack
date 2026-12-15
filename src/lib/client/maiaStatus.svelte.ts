// Reactive mirror of the client Maia model's health (see maia.ts), so the UI
// can show a message or a retry control when it fails. Written only by
// maia.ts; everything else treats it as read-only. Same shape as
// engineStatus (Stockfish), kept separate so a failed Maia never marks the
// Stockfish engine as failed, and the other way round.
import type { MaiaUnavailableReason } from './maia';

export const maiaStatus = $state<{
	state: 'idle' | 'loading' | 'ready' | 'failed';
	reason: MaiaUnavailableReason | null;
}>({ state: 'idle', reason: null });
