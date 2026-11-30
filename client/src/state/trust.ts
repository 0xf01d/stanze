/*
 A script address under Trusted Types.

 With require-trusted-types-for 'script' the page refuses a plain string at
 every script sink: a script tag, a worker, an audio worklet module. The rule
 here is the rule of the page: the address is this origin, or a blob of this
 origin. A browser without Trusted Types gets the string back, so a call site
 reads the same in both modes.
*/

type ScriptURLPolicy = { createScriptURL(url: string): string };

type TrustedTypesFactory = {
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): ScriptURLPolicy;
};

const factory = (window as unknown as { trustedTypes?: TrustedTypesFactory }).trustedTypes;

const policy = factory
  ? factory.createPolicy('stanze', {
      createScriptURL(url) {
        let parsed: URL;
        try {
          parsed = new URL(url, location.href);
        } catch {
          throw new TypeError('script url refused: ' + url);
        }
        if (parsed.origin !== location.origin) throw new TypeError('script url refused: ' + url);
        return url;
      },
    })
  : null;

// scriptURL marks the address of a script, a worker or an audio worklet module.
export function scriptURL(url) {
  return policy ? policy.createScriptURL(url) : url;
}

// ---------------------------------------------------------------- the sink
// scriptURL is the call a sink of the page makes. A library that starts a
// script of its own has no such call: MediaPipe's wasm loader builds a <script>
// element and assigns it a plain string, and it flattens anything it was handed
// first — vision_bundle.mjs, the `ta` helper, reads `e.src = t.toString()` — so
// a TrustedScriptURL put in its arguments is a string again by the time it
// reaches the sink. The rule can not be carried through the API, so it is
// applied at the sink: withScriptSink runs one load with every <script> element
// it creates handing its src to the same policy and the same origin rule. A URL
// off that rule still throws, into the loader's own promise, which is where a
// refusal belongs.
//
// It is installed for the length of one call and put back after, so a page that
// is not loading a model has the browser's own createElement.

type SrcAccessor = { get?: () => unknown; set?: (value: unknown) => void };

// srcAccessor walks up from the element to the interface that declares src:
// HTMLScriptElement.prototype. It answers null for a node that is not really a
// script, and the element is then left as the browser made it.
function srcAccessor(el: HTMLElement): SrcAccessor | null {
  for (let o = Object.getPrototypeOf(el); o; o = Object.getPrototypeOf(o)) {
    const d = Object.getOwnPropertyDescriptor(o, 'src');
    if (d && (d.set || d.get)) return d as SrcAccessor;
  }
  return null;
}

let sinkDepth = 0;

let pageCreate: typeof document.createElement | null = null;

function sinkInstall() {
  sinkDepth++;
  if (sinkDepth > 1 || pageCreate) return;
  // The browser's own function, kept as it is, so the restore puts back the
  // exact value the page had and not a bound copy of it.
  const page = document.createElement;
  pageCreate = page;
  document.createElement = function (this: Document, tag: string, options?: unknown) {
    const el = page.call(this, tag as never, options as never);
    if (String(tag).toLowerCase() !== 'script') return el;
    const native = srcAccessor(el);
    if (!native || !native.set) return el;
    const assign = native.set;
    let url = '';
    Object.defineProperty(el, 'src', {
      configurable: true,
      enumerable: true,
      get() {
        // The browser keeps the resolved address; the setter below is the only
        // writer, so the native getter is what a reader expects.
        return native.get ? native.get.call(el) : url;
      },
      set(value) {
        // A string is the untrusted form and the policy decides it. A
        // TrustedScriptURL is already a pass, and a browser without the API
        // hands the string straight back.
        const trusted = typeof value === 'string' ? scriptURL(value) : (value as string);
        assign.call(el, trusted);
        url = String(trusted);
      },
    }) as never;
    return el;
  } as typeof document.createElement;
}

function sinkRestore() {
  if (!sinkDepth) return;
  sinkDepth--;
  if (sinkDepth || !pageCreate) return;
  document.createElement = pageCreate;
  pageCreate = null;
}

// withScriptSink runs one script load with the page's own rule at the sink.
export async function withScriptSink<T>(run: () => Promise<T>): Promise<T> {
  sinkInstall();
  try {
    return await run();
  } finally {
    sinkRestore();
  }
}
