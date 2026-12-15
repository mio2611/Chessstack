// adapter-node compiles SvelteKit into a plain Node.js HTTP server.
// This is the correct adapter for a self-hosted Docker deployment.
// The built output lands in /build and is started with: node build/index.js
import adapter from '@sveltejs/adapter-node';

import { sveltekit } from '@sveltejs/kit/vite';
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit({ adapter: adapter() })],
	resolve: {
		// Client-side Maia (src/lib/client/maia.ts, via maia3-js) needs the
		// CPU/WASM build of onnxruntime-web only, with its WASM runtime served
		// from static/ort/ (copy-maia-assets.mjs) rather than inlined by Vite.
		// maia3-js imports the bare "onnxruntime-web" specifier, whose default
		// entry is the WebGPU-enabled bundle (a ~30MB extra .wasm that would
		// land in the build and that wasmPaths would not point at). The alias
		// selects the wasm-only entry, and the condition selects its
		// external-WASM variant (documented by onnxruntime-web for bundlers).
		alias: [{ find: /^onnxruntime-web$/, replacement: 'onnxruntime-web/wasm' }],
		conditions: [...defaultClientConditions, 'onnxruntime-web-use-extern-wasm']
	},
	build: { minify: false }
});
