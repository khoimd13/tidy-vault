/**
 * Chrome Web Store rule (MV3): no remotely hosted code, and no code built from strings. Vault Tidy
 * never loads code or models from the internet: the worker points transformers.js and ONNX
 * Runtime at files bundled in the extension (see src/ml/clip/clip.worker.ts). But the libraries
 * ship things a reviewer flags ("Blue Argon"):
 *
 * - ONNX Runtime falls back to `https://cdn.jsdelivr.net/npm/onnxruntime-web@<v>/dist/` for its
 *   loader (.mjs) and WebAssembly when no local path is set;
 * - transformers.js defaults to downloading models from `https://huggingface.co/`;
 * - Emscripten's embind (inside ONNX Runtime) builds some method callers with `new Function`.
 *   The extension's CSP (script-src 'self' 'wasm-unsafe-eval') already blocks that, so those
 *   callers can never run here; the AI works without them.
 *
 * This plugin rewrites all of that in the final (minified) code, including files copied from
 * public/, and the build fails if a remote code host or code generation is left.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { Plugin, ResolvedConfig } from 'vite';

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
  // embind's `new Function(Object.keys(x), body)`: the same EvalError the CSP would raise.
  [
    /(?:new\s+)?Function\(\s*Object\.keys\(\s*[\w$]+\s*\)\s*,\s*[\w$]+\s*\)/g,
    '(()=>{throw new EvalError("Code generation is disabled in this extension")})',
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

/** Code generation a reviewer would flag as dynamic code: `eval(` and `Function(`. */
export function findCodeGeneration(code: string): string[] {
  const found: string[] = [];
  if (/(^|[^\w.$])eval\(/.test(code)) found.push('eval(');
  if (/(^|[^\w.$])Function\(/.test(code)) found.push('Function(');
  return found;
}

/** Everything the build does to one shipped script. */
export function cleanScript(file: string, code: string): string {
  const out = rewriteRemoteDefaults(code);
  return WORKER_FILE.test(file) ? stripWorkerUrls(out) : out;
}

/** Why a shipped script would be rejected as remotely hosted or generated code; empty if fine. */
export function problems(file: string, code: string): string[] {
  const left = [...findRemoteHosts(code), ...findCodeGeneration(code)];
  if (WORKER_FILE.test(file) && new RegExp(ANY_URL.source).test(code)) {
    left.push('a web address in the AI worker');
  }
  return left;
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(path)));
    else out.push(path);
  }
  return out;
}

export function noRemoteCode(): Plugin {
  let config: ResolvedConfig | null = null;
  return {
    name: 'vault-tidy:no-remote-code',
    enforce: 'post',
    configResolved(resolved) {
      config = resolved;
    },
    // After minification, so the patterns match the code that ships.
    generateBundle(_options, bundle) {
      for (const [file, item] of Object.entries(bundle)) {
        let code: string | null = null;
        if (item.type === 'chunk') {
          item.code = cleanScript(file, item.code);
          code = item.code;
        } else if (/\.(m?js)$/.test(file) && typeof item.source === 'string') {
          item.source = cleanScript(file, item.source);
          code = item.source;
        }
        if (code === null) continue;
        const left = problems(file, code);
        if (left.length > 0) {
          this.error(
            `${file} still contains ${left.join(', ')}. The Chrome Web Store rejects remotely ` +
              'hosted or generated code; see scripts/noRemoteCode.ts.',
          );
        }
      }
    },
    // Files copied from public/ (the ONNX Runtime loader) skip the bundle, so the finished
    // output folder is cleaned and checked as a whole.
    async closeBundle() {
      if (!config || config.command !== 'build' || config.build.watch) return;
      const outDir = config.build.outDir;
      const bad: string[] = [];
      for (const path of await walk(outDir).catch(() => [] as string[])) {
        if (!/\.(m?js)$/.test(path)) continue;
        const file = relative(outDir, path).replace(/\\/g, '/');
        const before = await readFile(path, 'utf8');
        const after = cleanScript(file, before);
        if (after !== before) await writeFile(path, after);
        const left = problems(file, after);
        if (left.length > 0) bad.push(`${file}: ${left.join(', ')}`);
      }
      if (bad.length > 0) {
        throw new Error(
          `The package still contains remotely hosted or generated code:\n  ${bad.join('\n  ')}`,
        );
      }
    },
  };
}
