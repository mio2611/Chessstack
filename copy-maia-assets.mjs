// Copies the Maia 3 model and the onnxruntime-web WASM runtime from
// node_modules into static/, so SvelteKit serves them from the application's
// own origin (nothing is fetched from Hugging Face or a CDN at run time).
//
// Runs automatically before `npm run build` (see the "prebuild" script in
// package.json). Never committed to git, same convention as static/engine/.
// Unlike copy-engine-assets.mjs there is no download and no hash to pin here:
// both sources are npm packages installed by `npm ci`, whose integrity is
// already verified against package-lock.json.
//
// Files land in a directory named after the package version, so a version
// bump changes the URL: the browser's Cache Storage (used by maia3-js to keep
// the ~21MB model) and HTTP cache can never serve stale content under an old
// URL. src/lib/client/maia.ts builds its URLs from the same two versions.
// When bumping maia3-js or onnxruntime-web, update the constants below AND
// MAIA3_JS_VERSION / ORT_VERSION in src/lib/client/maia.ts; this script fails
// the build if the installed version differs from what is declared here.

import { copyFileSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nm = path.join(__dirname, 'node_modules');

const MAIA3_JS_VERSION = '0.2.0';
const ORT_VERSION = '1.31.1';

// [source relative to node_modules, destination relative to static/, minimum bytes]
// The size floor catches an empty or truncated copy.
const FILES = [
	[`maia3-js/models/maia3_5m.onnx`, `maia/${MAIA3_JS_VERSION}/maia3_5m.onnx`, 10_000_000],
	[
		`onnxruntime-web/dist/ort-wasm-simd-threaded.mjs`,
		`ort/${ORT_VERSION}/ort-wasm-simd-threaded.mjs`,
		10_000
	],
	[
		`onnxruntime-web/dist/ort-wasm-simd-threaded.wasm`,
		`ort/${ORT_VERSION}/ort-wasm-simd-threaded.wasm`,
		5_000_000
	]
];

function installedVersion(pkg) {
	return JSON.parse(readFileSync(path.join(nm, pkg, 'package.json'), 'utf8')).version;
}

for (const [pkg, expected] of [
	['maia3-js', MAIA3_JS_VERSION],
	['onnxruntime-web', ORT_VERSION]
]) {
	const actual = installedVersion(pkg);
	if (actual !== expected) {
		throw new Error(
			`${pkg}@${actual} is installed but copy-maia-assets.mjs expects ${expected}. ` +
				`Update the version constants here and in src/lib/client/maia.ts.`
		);
	}
}

for (const [src, dest, minBytes] of FILES) {
	const from = path.join(nm, src);
	const to = path.join(__dirname, 'static', dest);
	mkdirSync(path.dirname(to), { recursive: true });
	copyFileSync(from, to);
	const size = statSync(to).size;
	if (size < minBytes) {
		throw new Error(`${dest} is ${size} bytes, expected at least ${minBytes}.`);
	}
}

console.log(`[copy-maia-assets] Copied ${FILES.length} file(s) to static/maia/ and static/ort/`);
