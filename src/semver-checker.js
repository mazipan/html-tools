import semver from 'semver';

(() => {
  const $ = (id) => document.getElementById(id);

  // ── 1. Constants & defaults ─────────────────────────────────
  const PREFS_KEY = 'semver-checker:prefs';
  const DEFAULTS = { includePrerelease: false };
  const SAMPLE = { version: '1.2.3', range: '^1.0.0' };

  // ── 2. State ────────────────────────────────────────────────
  const state = { ...DEFAULTS, ...loadPrefs(), errorTarget: null, expanded: '' };
  state.includePrerelease = !!state.includePrerelease;

  // ── 3. Elements ─────────────────────────────────────────────
  const els = {
    version: $('sv-version'),
    range: $('sv-range'),
    pre: $('sv-pre'),
    clear: $('sv-clear'),
    error: $('sv-error'),
    errorWhere: $('sv-error-where'),
    errorMsg: $('sv-error-msg'),
    goto: $('sv-goto'),
    fix: $('sv-fix'),
    warn: $('sv-warn'),
    empty: $('sv-empty'),
    results: $('sv-results'),
    verdict: $('sv-verdict'),
    verdictText: $('sv-verdict-text'),
    verdictBadge: $('sv-verdict-badge'),
    breakdownWrap: $('sv-breakdown-wrap'),
    breakdown: $('sv-breakdown'),
    expansionWrap: $('sv-expansion-wrap'),
    expansion: $('sv-expansion'),
    minVersion: $('sv-min'),
    copyRange: $('sv-copy-range'),
  };

  // ── 4. Pure logic ───────────────────────────────────────────
  function loadPrefs() {
    try {
      const p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
      return p && typeof p === 'object' ? p : {};
    } catch {
      return {};
    }
  }
  function savePrefs() {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({ includePrerelease: state.includePrerelease }),
      );
    } catch {}
  }

  // Say what is wrong with a version string and where. Returns null when the
  // problem can't be pinned down (semver itself still decides validity).
  function diagnoseVersion(raw) {
    const lead = /^\s*[v=]?\s*/i.exec(raw)[0].length;
    const s = raw.trimEnd();
    let i = lead;
    const at = (a, b = a + 1) => [a, Math.max(b, a + 1)];
    const names = ['Major', 'Minor', 'Patch'];
    for (let n = 0; n < 3; n++) {
      if (n > 0) {
        if (i >= s.length) {
          const coerced = semver.coerce(raw);
          return {
            msg: `${names[n]} version is missing — a version has three numbers, MAJOR.MINOR.PATCH.`,
            at: at(Math.max(lead, s.length - 1), s.length),
            fix: coerced?.version,
          };
        }
        if (s[i] !== '.')
          return {
            msg: `Expected “.” before the ${names[n].toLowerCase()} number, found “${s[i]}”.`,
            at: at(i),
          };
        i++;
      }
      const m = /^\d+/.exec(s.slice(i));
      if (!m) {
        const ch = s[i];
        if (ch && /[x*]/i.test(ch))
          return {
            msg: `“${ch}” is a wildcard — wildcards belong in the range, a version must be exact.`,
            at: at(i),
          };
        return {
          msg: `${names[n]} version must be a number${ch ? `, found “${ch}”` : ''}.`,
          at: at(Math.min(i, Math.max(0, s.length - 1)), i + 1),
        };
      }
      if (m[0].length > 1 && m[0][0] === '0')
        return {
          msg: `${names[n]} version “${m[0]}” has a leading zero, which semver doesn’t allow.`,
          at: at(i, i + m[0].length),
          fix: semver.coerce(raw)?.version,
        };
      i += m[0].length;
    }
    const idents = (kind, stopAt) => {
      const start = i;
      let end = s.length;
      if (stopAt) {
        const p = s.indexOf(stopAt, i);
        if (p >= 0) end = p;
      }
      const body = s.slice(start, end);
      if (!body)
        return { msg: `${kind} is empty after “${s[start - 1]}”.`, at: at(start - 1, start) };
      let off = start;
      for (const id of body.split('.')) {
        if (!id)
          return {
            msg: `${kind} has an empty identifier (two dots in a row, or a trailing dot).`,
            at: at(Math.max(start, off - 1), off),
          };
        const bad = id.search(/[^0-9A-Za-z-]/);
        if (bad >= 0)
          return {
            msg: `“${id[bad]}” isn’t allowed in the ${kind.toLowerCase()} — use letters, digits and hyphens.`,
            at: at(off + bad),
          };
        if (kind === 'Pre-release' && /^0\d+$/.test(id))
          return {
            msg: `Numeric pre-release identifier “${id}” has a leading zero.`,
            at: at(off, off + id.length),
          };
        off += id.length + 1;
      }
      i = end;
      return null;
    };
    if (s[i] === '-') {
      i++;
      const e = idents('Pre-release', '+');
      if (e) return e;
    }
    if (s[i] === '+') {
      i++;
      const e = idents('Build metadata');
      if (e) return e;
    }
    if (i < s.length)
      return {
        msg: `Unexpected “${s[i]}” after the version — pre-release starts with “-”, build metadata with “+”.`,
        at: at(i),
      };
    return null;
  }

  // Find the comparator in a range that semver rejects.
  function diagnoseRange(raw) {
    let base = 0;
    const sets = raw.split('||');
    for (const set of sets) {
      if (semver.validRange(set) === null) {
        const toks = [];
        const re = /\S+/g;
        let m;
        while ((m = re.exec(set))) toks.push({ t: m[0], at: base + m.index });
        for (let k = 0; k < toks.length; k++) {
          let { t, at } = toks[k];
          let end = at + t.length;
          if (/^[<>=~^]+$/.test(t)) {
            const next = toks[k + 1];
            if (!next) return { msg: `Operator “${t}” needs a version after it.`, at: [at, end] };
            t += next.t;
            end = next.at + next.t.length;
            k++;
          }
          if (t === '-') {
            if (!toks[k - 1] || !toks[k + 1])
              return {
                msg: 'A hyphen range needs a version on both sides: “1.0.0 - 2.0.0”.',
                at: [at, end],
              };
            continue;
          }
          if (semver.validRange(t) === null)
            return { msg: `“${t}” isn’t a version or comparator.`, at: [at, end] };
        }
        if (!set.trim())
          return { msg: 'Empty alternative next to “||”.', at: [Math.max(0, base - 2), base] };
        return { msg: 'This part of the range isn’t valid.', at: [base, base + set.length] };
      }
      base += set.length + 2;
    }
    return null;
  }

  // ── 5. Render ───────────────────────────────────────────────
  const show = (el, on) => el.classList.toggle('hidden', !on);
  const mk = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  function showError(where, d, input, fallback) {
    els.errorWhere.textContent =
      d && input.value.length > 1 ? `${where} — column ${d.at[0] + 1}` : where;
    els.errorMsg.textContent = d ? d.msg : fallback;
    state.errorTarget = d ? { input, at: d.at } : null;
    show(els.goto, !!d);
    els.fix.dataset.value = d?.fix || '';
    els.fix.textContent = d?.fix ? `Use ${d.fix}` : '';
    show(els.fix, !!d?.fix);
    show(els.error, true);
    input.setAttribute('aria-invalid', 'true');
  }

  function renderBreakdown(parsed) {
    const cells = [
      ['Major', parsed.major],
      ['Minor', parsed.minor],
      ['Patch', parsed.patch],
      ['Pre-release', parsed.prerelease.length ? parsed.prerelease.join('.') : '—'],
      ['Build metadata', parsed.build.length ? parsed.build.join('.') : '—'],
    ];
    els.breakdown.replaceChildren(
      ...cells.map(([label, val]) => {
        const cell = mk('div', 'sv-cell');
        cell.append(mk('span', 'sv-cell-label', label), mk('strong', 'sv-cell-val', String(val)));
        return cell;
      }),
    );
  }

  function render() {
    const raw = els.version.value.trim();
    const rawRange = els.range.value.trim();
    const opts = { includePrerelease: state.includePrerelease };
    show(els.error, false);
    show(els.warn, false);
    els.version.removeAttribute('aria-invalid');
    els.range.removeAttribute('aria-invalid');
    state.errorTarget = null;
    show(els.clear, !!(els.version.value || els.range.value));

    if (!raw && !rawRange) {
      show(els.empty, true);
      show(els.results, false);
      return;
    }
    show(els.empty, false);
    show(els.results, true);

    const ver = raw ? semver.valid(raw) : null;
    if (raw && !ver)
      showError(
        'Version',
        diagnoseVersion(els.version.value),
        els.version,
        `“${raw}” is not a valid semver version.`,
      );
    show(els.breakdownWrap, !!ver);
    if (ver) renderBreakdown(semver.parse(ver));

    let expanded = null;
    if (rawRange) {
      expanded = semver.validRange(rawRange, opts);
      if (expanded === null && !(raw && !ver))
        showError(
          'Range',
          diagnoseRange(els.range.value),
          els.range,
          `“${rawRange}” is not a valid semver range.`,
        );
    }
    show(els.expansionWrap, expanded !== null);
    state.expanded = expanded || '';
    if (expanded !== null) {
      const lines = expanded.split('||').map((s) => s.trim() || '*');
      els.expansion.replaceChildren(
        ...lines.map((l, k) => mk('div', null, `${k ? '|| ' : ''}${l}`)),
      );
      let min = null;
      try {
        min = semver.minVersion(rawRange, opts);
      } catch {}
      els.minVersion.textContent = min
        ? `Lowest matching version: ${min.version}`
        : 'No version can satisfy this range.';
    }

    // Verdict
    const canCheck = ver && expanded !== null;
    show(els.verdict, !!canCheck);
    if (!canCheck) return;
    const ok = semver.satisfies(ver, rawRange, opts);
    els.verdict.classList.toggle('is-yes', ok);
    els.verdict.classList.toggle('is-no', !ok);
    els.verdictBadge.className = `badge ${ok ? 'badge-done' : 'badge-error'}`;
    els.verdictBadge.textContent = ok ? 'Satisfies' : 'Does not satisfy';
    els.verdictText.replaceChildren(
      mk('code', null, ver),
      ok ? ' is within ' : ' is outside ',
      mk('code', null, rawRange),
    );
    if (
      !ok &&
      !state.includePrerelease &&
      semver.prerelease(ver) &&
      semver.satisfies(ver, rawRange, { includePrerelease: true })
    ) {
      els.warn.textContent = `${ver} is a pre-release, which ranges skip unless they name a pre-release of the same version. It would match with “Include pre-releases” on.`;
      show(els.warn, true);
    }
  }

  // ── 6. Events ───────────────────────────────────────────────
  function flash(btn, text = '✓ Copied!') {
    const orig = btn.innerHTML;
    btn.textContent = text;
    setTimeout(() => {
      btn.innerHTML = orig;
    }, 1500);
  }
  els.version.addEventListener('input', render);
  els.range.addEventListener('input', () => {
    document.querySelectorAll('[data-range]').forEach((c) => {
      c.classList.toggle('on', c.dataset.range === els.range.value.trim());
      c.setAttribute('aria-pressed', String(c.dataset.range === els.range.value.trim()));
    });
    render();
  });
  document.querySelectorAll('[data-range]').forEach((chip) => {
    chip.addEventListener('click', () => {
      els.range.value = chip.dataset.range;
      els.range.dispatchEvent(new Event('input'));
    });
  });
  els.pre.addEventListener('change', () => {
    state.includePrerelease = els.pre.checked;
    savePrefs();
    render();
  });
  els.goto.addEventListener('click', () => {
    const t = state.errorTarget;
    if (!t) return;
    t.input.focus();
    t.input.setSelectionRange(t.at[0], Math.min(t.at[1], t.input.value.length));
  });
  els.fix.addEventListener('click', () => {
    if (!els.fix.dataset.value) return;
    els.version.value = els.fix.dataset.value;
    render();
  });
  els.clear.addEventListener('click', () => {
    els.version.value = '';
    els.range.value = '';
    els.range.dispatchEvent(new Event('input'));
    els.version.focus();
  });
  $('sv-sample').addEventListener('click', () => {
    els.version.value = SAMPLE.version;
    els.range.value = SAMPLE.range;
    els.range.dispatchEvent(new Event('input'));
  });
  els.copyRange.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(state.expanded);
      flash(els.copyRange);
    } catch {
      flash(els.copyRange, 'Copy failed');
    }
  });

  // ── 7. Init ─────────────────────────────────────────────────
  els.pre.checked = state.includePrerelease;
  els.range.dispatchEvent(new Event('input'));
})();
