// Cross-page file handoff (classic script, loaded on every page from
// _partials/footer-script.html).
//
// The homepage drop zone stores the dropped files in IndexedDB and navigates
// to `/<tool>?handoff=1`. On arrival this script reads the files back and
// feeds them to the tool the same way a user would:
//   1. the first <input type="file"> whose `accept` matches → set `.files`
//      and dispatch `change` (tools already listen for that), or
//   2. for text files, the first editable <textarea> → set `.value` and
//      dispatch `input`.
// Tool pages need no changes. Exposes window.HTMLTOOLS_HANDOFF.save() for the
// homepage.
(() => {
  const DB = 'htmltools';
  const STORE = 'handoff';
  const KEY = 'files';
  const MAX_AGE_MS = 5 * 60 * 1000;
  const MAX_TEXT_BYTES = 5 * 1024 * 1024;

  function open() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function tx(mode, fn) {
    return open().then(
      (db) =>
        new Promise((resolve, reject) => {
          const t = db.transaction(STORE, mode);
          const out = fn(t.objectStore(STORE));
          t.oncomplete = () => {
            db.close();
            resolve(out && 'result' in out ? out.result : undefined);
          };
          t.onerror = () => reject(t.error);
        }),
    );
  }

  const save = (files) => tx('readwrite', (s) => s.put({ at: Date.now(), files: [...files] }, KEY));
  const take = () =>
    tx('readwrite', (s) => {
      const req = s.get(KEY);
      s.delete(KEY);
      return req;
    });

  window.HTMLTOOLS_HANDOFF = { save };

  const params = new URLSearchParams(location.search);
  if (!params.has('handoff') || !('indexedDB' in window)) return;

  // Drop the flag from the URL so a reload doesn't try again.
  params.delete('handoff');
  const qs = params.toString();
  history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);

  function accepts(input, file) {
    const accept = (input.getAttribute('accept') || '').trim();
    if (!accept) return true;
    const name = file.name.toLowerCase();
    const type = (file.type || '').toLowerCase();
    return accept
      .split(',')
      .map((a) => a.trim().toLowerCase())
      .some((a) =>
        a === '*' || a === '*/*'
          ? true
          : a.startsWith('.')
            ? name.endsWith(a)
            : a.endsWith('/*')
              ? type.startsWith(a.slice(0, -1))
              : a === type,
      );
  }

  const isTextLike = (f) =>
    /^text\/|json|xml|yaml|javascript|sql|csv|svg/.test(f.type) ||
    /\.(txt|md|markdown|json|ya?ml|csv|tsv|sql|html?|xml|svg|css|js|ts|log)$/i.test(f.name);

  function deliver(files) {
    const inputs = [...document.querySelectorAll('main input[type="file"], input[type="file"]')];
    const seen = new Set();
    for (const input of inputs) {
      if (seen.has(input)) continue;
      seen.add(input);
      const matching = files.filter((f) => accepts(input, f));
      if (!matching.length) continue;
      const dt = new DataTransfer();
      for (const f of input.multiple ? matching : matching.slice(0, 1)) dt.items.add(f);
      input.files = dt.files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    const file = files[0];
    const area = [...document.querySelectorAll('main textarea')].find(
      (t) => !t.readOnly && !t.disabled && t.offsetParent !== null,
    );
    if (area && file && isTextLike(file) && file.size <= MAX_TEXT_BYTES) {
      file.text().then((text) => {
        area.value = text;
        area.dispatchEvent(new Event('input', { bubbles: true }));
        area.dispatchEvent(new Event('change', { bubbles: true }));
        area.focus();
      });
      return true;
    }
    return false;
  }

  function run() {
    take()
      .then((rec) => {
        if (!rec || !rec.files || !rec.files.length || Date.now() - rec.at > MAX_AGE_MS) return;
        // Let the page's own init (which may run on DOMContentLoaded/load) finish first.
        setTimeout(() => deliver(rec.files), 50);
      })
      .catch(() => {});
  }

  if (document.readyState === 'complete') run();
  else addEventListener('load', run, { once: true });
})();
