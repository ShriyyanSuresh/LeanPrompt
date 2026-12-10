// Token counting with a lazily loaded tokenizer.
// The exact GPT-4o tokenizer (o200k) is ~2.8 MB, so it ships as a separate file that is only
// imported the first time the user interacts with a chat box. Until then we use an estimate.

let mod = null;
let loading = null;

export const approx = (text) => Math.ceil(String(text).length / 3.8);

export function isExact() {
  return !!mod;
}

export function loadTokenizer() {
  if (mod) return Promise.resolve(true);
  if (!loading) {
    loading = import(chrome.runtime.getURL("tokenizer.js"))
      .then((m) => {
        mod = m;
        return true;
      })
      .catch(() => false);
  }
  return loading;
}

export function count(text) {
  if (!text) return 0;
  if (mod) {
    try {
      return mod.countTokens(text);
    } catch {
      /* fall through */
    }
  }
  return approx(text);
}
