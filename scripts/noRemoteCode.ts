/**
 * Chrome Web Store rule (MV3): no remotely hosted code. Vault Tidy never loads code or models from
 * the internet: the worker points transformers.js and ONNX Runtime at files bundled in the
 * extension (see src/ml/clip/clip.worker.ts). But both libraries ship *defaults* that would:
 *
 * - ONNX Runtime falls back to `https://cdn.jsdelivr.net/npm/onnxruntime-web@<v>/dist/` for its
 *   loader (.mjs) and WebAssembly when no local path is set;
 * - transformers.js defaults to downloading models from `https://huggingface.co/`.
 *
 * Store review flags those strings ("Blue Argon"), so this plugin rewrites them in the final
 * (minified) code to point inside the extension, and the build fails if a remote code host is left.
 */
import type { Plugin } from 'vite';

/** Hosts that would mean code or models from the internet if they reached the build. */
export const REMOTE_CODE_HOSTS = [
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'esm.sh',
  'esm.run',
  'huggingface.co',
  'hf.co/',
] as const;

const QUOTE = '["\'`]';

const REWRITES: [RegExp, string][] = [
  // ONNX Runtime's CDN fallback: point it at the copy bundled at /ort/ in the extension.
  [/https:\/\/cdn\.jsdelivr\.net\/npm\/onnxruntime-web@\$\{[^}]*\}\/dist\//g, '/ort/'],
  // transformers.js defaults: no remote host, remote models off.
  [new RegExp(`remoteHost:\\s*${QUOTE}https://huggingface\\.co/${QUOTE}`, 'g'), 'remoteHost:""'],
  [/allowRemoteModels:\s*(?:!0|true)/g, 'allowRemoteModels:false'],
  // The hosts transformers.js attaches a Hugging Face token for: none, since nothing is fetched.
  [
    new RegExp(
      `\\[\\s*${QUOTE}huggingface\\.co${QUOTE}\\s*,\\s*${QUOTE}hf\\.co${QUOTE}\\s*\\]`,
      'g',
    ),
    '[]',
  ],
];

export function rewriteRemoteDefaults(code: string): string {
  let out = code;
  for (const [pattern, replacement] of REWRITES) out = out.replace(pattern, replacement);
  return out;
}

/**
 * The AI worker needs no web address at all (model and runtime are bundled), so the only ones
 * left are documentation links in the libraries' error messages. They load nothing, but they are
 * removed so a reviewer scanning the worker finds no URL to question.
 */
const WORKER_FILE = /clip\.worker/;
const ANY_URL = /https?:\/\/[^\s"'`)]+/g;

export function stripWorkerUrls(code: string): string {
  return code.replace(ANY_URL, '(see the library documentation)');
}

export function findRemoteHosts(code: string): string[] {
  return REMOTE_CODE_HOSTS.filter((host) => code.includes(host));
}

export function noRemoteCode(): Plugin {
  return {
    name: 'vault-tidy:no-remote-code',
    enforce: 'post',
    // After minification, so the patterns match the code that ships.
    generateBundle(_options, bundle) {
      for (const [file, item] of Object.entries(bundle)) {
        let code: string | null = null;
        const clean = (c: string) => {
          const out = rewriteRemoteDefaults(c);
          return WORKER_FILE.test(file) ? stripWorkerUrls(out) : out;
        };
        if (item.type === 'chunk') {
          item.code = clean(item.code);
          code = item.code;
        } else if (/\.(m?js)$/.test(file) && typeof item.source === 'string') {
          item.source = clean(item.source);
          code = item.source;
        }
        if (code === null) continue;
        const left = findRemoteHosts(code);
        if (WORKER_FILE.test(file) && ANY_URL.test(code))
          left.push('a web address in the AI worker');
        ANY_URL.lastIndex = 0;
        if (left.length > 0) {
          this.error(
            `${file} still references remote code hosts (${left.join(', ')}). ` +
              'The Chrome Web Store rejects remotely hosted code; see scripts/noRemoteCode.ts.',
          );
        }
      }
    },
  };
}
