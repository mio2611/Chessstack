/** Opening names as shown in the repertoire tree. */

/** Positions per request to /api/eco/batch, well under the 512 KB body limit. */
export const ECO_BATCH_SIZE = 2000;

const parts = (name: string) => name.split(/: |, /);

/**
 * What `name` adds to `parent`, in the "Family: Variation, Line" format of the
 * Lichess dataset. The full name when nothing is left to show.
 */
export function nameSuffix(name: string, parent: string | null): string {
	if (!parent) return name;
	const own = parts(name);
	const above = parts(parent);
	let common = 0;
	while (common < own.length && own[common] === above[common]) common++;
	if (common === 0 || common === own.length) return name;
	return own.slice(common).join(', ');
}

/**
 * A caption on at most two lines: the family apart from its variation. A long
 * suffix has no family left and breaks at its first comma.
 */
export function captionLines(text: string): string[] {
	const family = text.indexOf(': ');
	const at = family >= 0 ? family : text.length > 32 ? text.indexOf(', ') : -1;
	return at < 0 ? [text] : [text.slice(0, at), text.slice(at + 2)];
}
