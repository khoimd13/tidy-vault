import { describe, expect, it } from 'vitest';
import {
  findCodeGeneration,
  findRemoteHosts,
  rewriteRemoteDefaults,
  stripWorkerUrls,
} from '../../scripts/noRemoteCode';

describe('no remotely hosted code in the build', () => {
  it("points ONNX Runtime's CDN fallback at the bundled copy", () => {
    const code =
      'let e=`https://cdn.jsdelivr.net/npm/onnxruntime-web@${Ul.versions.web}/dist/`,t=`.asyncify`';
    const out = rewriteRemoteDefaults(code);
    expect(out).toBe('let e=`/ort/`,t=`.asyncify`');
    expect(findRemoteHosts(out)).toEqual([]);
  });

  it("turns off transformers.js' remote model defaults in any quote style", () => {
    for (const q of ['`', '"', "'"]) {
      const code = `allowRemoteModels:!0,remoteHost:${q}https://huggingface.co/${q},x:1`;
      const out = rewriteRemoteDefaults(code);
      expect(out).toBe('allowRemoteModels:false,remoteHost:"",x:1');
      expect(findRemoteHosts(out)).toEqual([]);
    }
  });

  it('finds remote code hosts that are left', () => {
    expect(findRemoteHosts('import("https://unpkg.com/x")')).toEqual(['unpkg.com']);
    expect(findRemoteHosts('fetch(`https://huggingface.co/`)')).toEqual(['huggingface.co']);
    expect(findRemoteHosts('"https://photos.google.com/"')).toEqual([]);
  });

  it('empties the Hugging Face token host list', () => {
    const out = rewriteRemoteDefaults('jc(e,[`http:`,`https:`],[`huggingface.co`,`hf.co`])');
    expect(out).toBe('jc(e,[`http:`,`https:`],[])');
    expect(findRemoteHosts(out)).toEqual([]);
  });

  it('removes documentation links from the AI worker', () => {
    expect(stripWorkerUrls('see https://web.dev/cross-origin-isolation-guide/ for more')).toBe(
      'see (see the library documentation) for more',
    );
  });

  it("replaces embind's generated method callers with the error the CSP would raise", () => {
    for (const code of [
      'c=(new Function(Object.keys(k),h))(...Object.values(k))',
      'n=Function(Object.keys(o),s)(...Object.values(o))',
    ]) {
      const out = rewriteRemoteDefaults(code);
      expect(findCodeGeneration(out)).toEqual([]);
      expect(out).toContain('throw new EvalError');
    }
  });

  it('finds eval and Function constructors, not ordinary names', () => {
    expect(findCodeGeneration('x=eval("1")')).toEqual(['eval(']);
    expect(findCodeGeneration('y=new Function("a","return a")')).toEqual(['Function(']);
    expect(findCodeGeneration('obj.eval(x);isFunction(y);typeof z==="function"')).toEqual([]);
  });
});
