// Pure helpers behind the /stats retention and matured-cards charts.
//
// No database or framework imports so the arithmetic can be checked in
// isolation: see scripts/check-stats-aggregation.ts.
//
// The server turns raw review_log rows into one DailyStat per local calendar
// day (buildDailyStats). The client then picks a period and folds those days
// into chart buckets (buildChartData): days for "1 month", weeks otherwise.

import { Rating, State } from './fsrs';
import { STARTING_FEN, fenKey } from './fen';
import { periodStartDay, makeDayFormatter } from './local-days';

/** Anki's convention: a card is mature once its interval reaches 21 days. */
export const MATURE_THRESHOLD_DAYS = 21;

/** True when a card in `state` with a scheduled interval of `scheduledDays` is mature. */
export function isMature(
	state: number | null | undefined,
	scheduledDays: number | null | undefined
): boolean {
	return state === State.Review && (scheduledDays ?? 0) >= MATURE_THRESHOLD_DAYS;
}

/** The review_log columns the aggregation needs. */
export interface ReviewLogRow {
	reviewedAt: Date;
	rating: number;
	source: string;
	stateBefore: number;
	scheduledDaysBefore: number | null;
	stateAfter: number;
	scheduledDaysAfter: number;
}

/** One local calendar day of review activity. */
export interface DailyStat {
	day: string; // YYYY-MM-DD in the viewer's time zone
	youngReviews: number;
	youngSuccess: number;
	matureReviews: number;
	matureSuccess: number;
	matured: number; // cards that became mature this day
	lost: number; // cards that stopped being mature this day
}

/** Reviews that count toward retention: scheduled drill reviews of cards in the Review state. */
export function countsForRetention(row: ReviewLogRow): boolean {
	return row.source === 'DRILL' && row.stateBefore === State.Review;
}

/** Folds log rows into one entry per local day (days without any event are omitted), oldest first. */
export function buildDailyStats(rows: ReviewLogRow[], timeZone: string): DailyStat[] {
	const dayOf = makeDayFormatter(timeZone);
	const byDay = new Map<string, DailyStat>();
	for (const row of rows) {
		const day = dayOf(row.reviewedAt);
		let stat = byDay.get(day);
		if (!stat) {
			stat = {
				day,
				youngReviews: 0,
				youngSuccess: 0,
				matureReviews: 0,
				matureSuccess: 0,
				matured: 0,
				lost: 0
			};
			byDay.set(day, stat);
		}

		if (countsForRetention(row)) {
			const success = row.rating !== Rating.Again;
			if (isMature(row.stateBefore, row.scheduledDaysBefore)) {
				stat.matureReviews++;
				if (success) stat.matureSuccess++;
			} else {
				stat.youngReviews++;
				if (success) stat.youngSuccess++;
			}
		}

		// Maturity transitions count every source: a game-review failure that
		// resets a mature card is a real loss even though it is not a scheduled review.
		const wasMature = isMature(row.stateBefore, row.scheduledDaysBefore);
		const nowMature = isMature(row.stateAfter, row.scheduledDaysAfter);
		if (!wasMature && nowMature) stat.matured++;
		else if (wasMature && !nowMature) stat.lost++;
	}
	return Array.from(byDay.values()).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

// ─── Periods and buckets ─────────────────────────────────────────────────────

export type Period = '1m' | '1y' | 'all';
export type Granularity = 'day' | 'week';

export const PERIOD_DAYS: Record<Exclude<Period, 'all'>, number> = { '1m': 30, '1y': 365 };

/** The calendar day `n` days after (or before, if negative) a YYYY-MM-DD string. */
export function addDays(day: string, n: number): string {
	const d = new Date(`${day}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return d.toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (both YYYY-MM-DD), inclusive of both ends. */
export function inclusiveDayCount(from: string, to: string): number {
	const ms = new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime();
	return Math.round(ms / 86_400_000) + 1;
}

export interface ChartBucket {
	start: string; // first day of the bucket (the day itself, or the Monday of the week)
	youngReviews: number;
	youngSuccess: number;
	matureReviews: number;
	matureSuccess: number;
	matured: number;
	lost: number;
}

export interface ChartData {
	granularity: Granularity;
	buckets: ChartBucket[];
	firstDay: string; // first day covered by the chart
	rangeDays: number; // days from firstDay to today, inclusive
}

function emptyBucket(start: string): ChartBucket {
	return {
		start,
		youngReviews: 0,
		youngSuccess: 0,
		matureReviews: 0,
		matureSuccess: 0,
		matured: 0,
		lost: 0
	};
}

/**
 * Buckets for a period ending on `today`. The axis never starts before the
 * first logged day (the log is not retroactive, so earlier days are unknown
 * rather than empty). Returns null when there is no log at all.
 */
export function buildChartData(
	daily: DailyStat[],
	period: Period,
	today: string
): ChartData | null {
	if (daily.length === 0) return null;

	const firstLogged = daily[0].day;
	let firstDay = firstLogged;
	if (period !== 'all') {
		const windowStart = addDays(today, -(PERIOD_DAYS[period] - 1));
		if (windowStart > firstDay) firstDay = windowStart;
	}
	if (firstDay > today) firstDay = today;

	const granularity: Granularity = period === '1m' ? 'day' : 'week';
	const keyOf = (day: string) => (granularity === 'day' ? day : periodStartDay(day, 'weekly'));

	// Every bucket between the first and last key exists, even when empty.
	const buckets = new Map<string, ChartBucket>();
	const step = granularity === 'day' ? 1 : 7;
	for (let key = keyOf(firstDay); key <= keyOf(today); key = addDays(key, step)) {
		buckets.set(key, emptyBucket(key));
	}

	for (const d of daily) {
		if (d.day < firstDay || d.day > today) continue;
		const b = buckets.get(keyOf(d.day));
		if (!b) continue;
		b.youngReviews += d.youngReviews;
		b.youngSuccess += d.youngSuccess;
		b.matureReviews += d.matureReviews;
		b.matureSuccess += d.matureSuccess;
		b.matured += d.matured;
		b.lost += d.lost;
	}

	return {
		granularity,
		buckets: Array.from(buckets.values()),
		firstDay,
		rangeDays: inclusiveDayCount(firstDay, today)
	};
}

/** Success rate in [0, 1], or null when there is nothing to divide. */
export function rate(success: number, total: number): number | null {
	return total > 0 ? success / total : null;
}

/** Net change in matured cards per bucket, plus the running total. */
export function netSeries(buckets: ChartBucket[]): { net: number[]; cumulative: number[] } {
	const net: number[] = [];
	const cumulative: number[] = [];
	let sum = 0;
	for (const b of buckets) {
		const n = b.matured - b.lost;
		sum += n;
		net.push(n);
		cumulative.push(sum);
	}
	return { net, cumulative };
}

// ─── Axis helpers ────────────────────────────────────────────────────────────

/** Smallest 1, 2, 5 x 10^k that is >= x (x > 0). */
export function niceCeil(x: number): number {
	if (x <= 0) return 1;
	const exp = Math.floor(Math.log10(x));
	const base = 10 ** exp;
	const m = x / base;
	const nice = m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10;
	return nice * base;
}

/**
 * Two value ranges (each with min <= 0 <= max) widened so that zero sits at the
 * same relative height in both. Lets a bar axis and a cumulative-line axis
 * share one zero line.
 */
export function alignZero(
	a: [number, number],
	b: [number, number]
): { a: [number, number]; b: [number, number] } {
	const negFraction = (r: [number, number]) => {
		const neg = -r[0];
		const pos = r[1];
		return neg + pos > 0 ? neg / (neg + pos) : 0;
	};
	const fz = Math.max(negFraction(a), negFraction(b));
	const widen = (r: [number, number]): [number, number] => {
		const neg = -r[0];
		const pos = r[1];
		if (fz <= 0) return [0, niceCeil(pos || 1)];
		if (fz >= 1) return [-niceCeil(neg || 1), 0];
		const total = niceCeil(Math.max(neg / fz, pos / (1 - fz)) || 1);
		return [-fz * total, (1 - fz) * total];
	};
	return { a: widen(a), b: widen(b) };
}

// ─── Struggling cards (the red dot on the Build tree) ────────────────────────

/** A card with at least this many lapses that is not mature gets the red dot. */
export const STRUGGLE_LAPSE_THRESHOLD = 3;

/**
 * True when the Build tree shows the red dot on a card. Single source of truth
 * for HorizontalTree and the /stats snapshots, so the dots and the chart cannot drift.
 * Maturity is isMature above (Anki's convention, 21 days or more) everywhere.
 */
export function isStrugglingCard(card: {
	state: number | null;
	lapses: number | null;
	scheduledDays: number | null;
}): boolean {
	return (
		(card.lapses ?? 0) >= STRUGGLE_LAPSE_THRESHOLD &&
		!isMature(card.state ?? State.New, card.scheduledDays)
	);
}

// ─── Card snapshots (total and struggling cards over time) ───────────────────

/** One stored snapshot: the counts of one local day. */
export interface CardSnapshotPoint {
	day: string; // YYYY-MM-DD in the viewer's time zone
	total: number;
	struggling: number;
}

export interface SnapshotBucket {
	start: string; // first day of the bucket (the day itself, or the Monday of the week)
	total: number; // value at the end of the bucket
	struggling: number;
}

export interface SnapshotSeries {
	granularity: Granularity;
	buckets: SnapshotBucket[];
	firstDay: string;
}

/**
 * Snapshot values per bucket for a period ending on `today`. A snapshot is a
 * level, not a flow: days without a snapshot (app not opened) carry the last
 * known value forward, and a week shows its last value. The axis never starts
 * before the first snapshot. Returns null when there is none.
 */
export function buildSnapshotSeries(
	points: CardSnapshotPoint[],
	period: Period,
	today: string
): SnapshotSeries | null {
	const sorted = points
		.filter((p) => p.day <= today)
		.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
	if (sorted.length === 0) return null;

	let firstDay = sorted[0].day;
	if (period !== 'all') {
		const windowStart = addDays(today, -(PERIOD_DAYS[period] - 1));
		if (windowStart > firstDay) firstDay = windowStart;
	}

	const granularity: Granularity = period === '1m' ? 'day' : 'week';
	const keyOf = (day: string) => (granularity === 'day' ? day : periodStartDay(day, 'weekly'));
	const step = granularity === 'day' ? 1 : 7;

	const buckets: SnapshotBucket[] = [];
	let i = 0;
	let last = sorted[0];
	for (let key = keyOf(firstDay); key <= keyOf(today); key = addDays(key, step)) {
		const end = addDays(key, step - 1);
		while (i < sorted.length && sorted[i].day <= end) {
			last = sorted[i];
			i++;
		}
		buckets.push({ start: key, total: last.total, struggling: last.struggling });
	}
	return { granularity, buckets, firstDay };
}

/** Window of the "Trouble by Opening" widget: recent lapses only, in days. */
export const OPENING_LAPSE_WINDOW_DAYS = 90;

/** A review_log row plus the card it graded. */
export type CardReviewLogRow = ReviewLogRow & { cardId: number };

/**
 * A lapse in the log: an Again on a card that was in the Review state. Same
 * rule as the lapses counter of ts-fsrs. Scheduled drill reviews and
 * game-review failures both count, since both are a real failure to recall a
 * repertoire move (retention only counts drill reviews).
 */
export function isLapseRow(row: ReviewLogRow): boolean {
	return (
		(row.source === 'DRILL' || row.source === 'REVIEW_DEVIATION') &&
		row.stateBefore === State.Review &&
		row.rating === Rating.Again
	);
}

/** Lapses per card id among the rows reviewed at or after `since`. */
export function countRecentLapsesByCard(
	rows: CardReviewLogRow[],
	since: Date
): Map<number, number> {
	const byCard = new Map<number, number>();
	for (const row of rows) {
		if (row.reviewedAt < since || !isLapseRow(row)) continue;
		byCard.set(row.cardId, (byCard.get(row.cardId) ?? 0) + 1);
	}
	return byCard;
}

/**
 * Ids of the "end cards": the card's move leads to a position from which the
 * repertoire holds no move at all. Typically a line whose continuation has
 * not been built yet. A card whose move cannot be found among `moves` is not
 * reported (unknown, not terminal).
 */
export function findEndCardIds(
	cards: { id: number; fromFen: string; san: string }[],
	moves: { fromFen: string; toFen: string; san: string }[]
): Set<number> {
	const hasContinuation = new Set<string>();
	const resultOf = new Map<string, string>();
	for (const m of moves) {
		hasContinuation.add(fenKey(m.fromFen));
		resultOf.set(`${fenKey(m.fromFen)}|${m.san}`, fenKey(m.toFen));
	}
	const ids = new Set<number>();
	for (const c of cards) {
		const after = resultOf.get(`${fenKey(c.fromFen)}|${c.san}`);
		if (after !== undefined && !hasContinuation.has(after)) ids.add(c.id);
	}
	return ids;
}

/** End cards listed per opening in the "Trouble by Opening" widget. */
export const END_CARDS_PER_OPENING = 5;

/** An end card that lapsed recently, with the Build deep link that lands after its move. */
export interface EndCardLapse {
	cardId: number;
	san: string;
	/** Comma-separated SANs from the starting position up to and including `san`; null if unreachable. */
	line: string | null;
	lapses: number;
}

/**
 * Shortest SAN path (breadth-first, same walk as the Gap Finder) from the
 * standard starting position to every position of the repertoire graph,
 * keyed by fenKey. Positions not reachable from the start are absent.
 */
export function sanPathsFromStart(
	moves: { fromFen: string; toFen: string; san: string }[]
): Map<string, string[]> {
	const children = new Map<string, { toFen: string; san: string }[]>();
	for (const m of moves) {
		const key = fenKey(m.fromFen);
		let list = children.get(key);
		if (!list) {
			list = [];
			children.set(key, list);
		}
		list.push(m);
	}
	const root = fenKey(STARTING_FEN);
	const paths = new Map<string, string[]>([[root, []]]);
	const queue = [root];
	for (let i = 0; i < queue.length; i++) {
		const current = queue[i];
		const path = paths.get(current)!;
		for (const child of children.get(current) ?? []) {
			const key = fenKey(child.toFen);
			if (paths.has(key)) continue;
			paths.set(key, [...path, child.san]);
			queue.push(key);
		}
	}
	return paths;
}

/** Most-failed end cards first, then those with a Build link, then by line so the order is stable. */
export function topEndCardLapses(
	cards: EndCardLapse[],
	limit: number
): { shown: EndCardLapse[]; more: number } {
	const sorted = [...cards].sort(
		(a, b) =>
			b.lapses - a.lapses ||
			Number(a.line === null) - Number(b.line === null) || // cards with a Build link first
			(a.line ?? a.san).localeCompare(b.line ?? b.san) ||
			a.cardId - b.cardId
	);
	return { shown: sorted.slice(0, limit), more: Math.max(0, sorted.length - limit) };
}
