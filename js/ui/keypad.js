// On-screen calculator keypad for amount fields on touch screens. The phone's
// own keyboard is kept away (inputmode="none") and this one types into the
// field instead: digits, 00, + − × ÷, % and one big key that calculates ("=")
// while the field holds a calculation and closes the keypad ("✓") otherwise.
// What each key does to the text is in core/keypad.js.
//
// The keypad closes the way people expect a phone keyboard to close:
//  - the ✓ key and the "Hide" button above the keys;
//  - a tap anywhere outside the field and the keypad (iOS does not take the
//    focus away on such a tap, so it is caught here);
//  - dragging the keypad down by its top bar;
//  - the system Back button or gesture (Android), which otherwise would leave the app;
//  - Escape on a hardware keyboard.
// Tapping another amount field moves the keypad over to it without closing.
import { evaluate, isExpression } from '../core/expression.js';
import { formatNumber, plainNumber } from '../core/format.js';
import { sheetShouldClose } from '../core/gestures.js';
import { applyKey } from '../core/keypad.js';
import { $, replayAnimation } from './dom.js';

const REPEAT_DELAY_MS = 400; // holding ⌫: first repeat after this…
const REPEAT_START_MS = 110; // …then every this many ms…
const REPEAT_MIN_MS = 35; // …speeding up to this
const REPEAT_SPEEDUP = 0.85;
const SLIDE_MS = 300; // the opening transition in the stylesheet
const GAP_PX = 12; // between the field and the keypad
const HAPTIC_MS = 8;

const ICON_DONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

export function createKeypad(app) {
  const el = {
    pad: $('#keypad'),
    grip: $('#keypad-grip'),
    label: $('#keypad-label'),
    preview: $('#keypad-preview'),
    dot: $('#keypad [data-key="dot"]'),
    back: $('#keypad [data-key="back"]'),
    clear: $('#keypad [data-key="clear"]'),
    confirm: $('#keypad [data-key="equals"]')
  };
  // Phones and tablets. With a mouse and a real keyboard it would only be in the way.
  const enabled = matchMedia('(pointer: coarse)').matches;
  document.body.classList.toggle('uses-keypad', enabled);

  const fields = new Map(); // input → its options
  const companions = new Set(); // elements a tap on which keeps the keypad open
  let current = null; // the field the keypad types into
  let repeatTimer = 0;
  let confirmMode = '';

  const decimalSign = () => formatNumber(1.5, app.locale(), 1).replace(/\d/g, '');
  const optionsOf = input => fields.get(input) ?? {};
  const haptic = () => { try { navigator.vibrate?.(HAPTIC_MS); } catch { /* not allowed */ } };

  function labelFor(input) {
    return optionsOf(input).label?.()
      ?? document.querySelector(`label[for="${input.id}"]`)?.textContent.trim()
      ?? input.getAttribute('aria-label')
      ?? '';
  }

  /**
   * The line above the keys: "= 1 234,56" while the field holds a calculation,
   * followed by what the amount comes to (the field's hint, e.g. "≈ 54,17 USD"),
   * so the result stays in sight while the keypad covers the page.
   */
  function renderPreview() {
    el.preview.classList.remove('is-error');
    if (!current) return;
    const text = current.value;
    const calc = isExpression(text);
    const value = evaluate(text);
    const format = optionsOf(current).format ?? (number => formatNumber(number, app.locale(), 6));
    const parts = [];
    if (calc && value != null) parts.push(`= ${format(value)}`);
    const hint = value == null ? '' : optionsOf(current).hint?.() ?? '';
    if (hint) parts.push(hint);
    el.preview.textContent = parts.join('  ·  ');

    el.clear.classList.toggle('has-value', text !== '');
    // One big key: "=" while there is something to calculate, "✓" to finish
    const mode = calc ? 'equals' : 'done';
    if (mode !== confirmMode) {
      confirmMode = mode;
      el.confirm.classList.toggle('is-done', mode === 'done');
      if (mode === 'equals') el.confirm.textContent = '=';
      else el.confirm.innerHTML = ICON_DONE;
      el.confirm.setAttribute('aria-label', app.t(mode === 'equals' ? 'keyEquals' : 'keyDone'));
    }
  }

  function showError() {
    el.preview.textContent = app.t('keypadError');
    replayAnimation(el.preview, 'is-error');
  }

  /** Scrolls the page so the field is not hidden behind the keypad. */
  function keepVisible() {
    if (!current) return;
    const limit = window.innerHeight - el.pad.offsetHeight - GAP_PX;
    const box = current.getBoundingClientRect();
    if (box.bottom > limit) window.scrollBy({ top: box.bottom - limit, behavior: 'smooth' });
    else if (box.top < GAP_PX) window.scrollBy({ top: box.top - GAP_PX, behavior: 'smooth' });
  }

  const measure = () => document.documentElement.style.setProperty('--keypad-h', `${el.pad.offsetHeight}px`);

  // ---------- the Back button closes the keypad, not the app ----------
  // While the keypad is open there is one extra history entry. Back takes it
  // away and closes the keypad; closing it any other way takes it away too.
  let pushed = false;
  let restoreOnPop = null; // the address to put back after our own history.back()
  let pushAfterPop = false; // reopened before that history.back() was done: push when it is
  const stateWithout = () => {
    const { keypad, ...rest } = history.state ?? {};
    return rest;
  };
  if (history.state?.keypad) history.replaceState(stateWithout(), ''); // reloaded with the keypad open

  function pushEntry() {
    if (pushed) return;
    // history.back() is asynchronous: an entry pushed before it lands would be the one it takes away
    if (restoreOnPop) {
      pushAfterPop = true;
      return;
    }
    // Chrome skips entries pushed without a tap when going back, and our own
    // history.back() would then leave the page: no tap, no entry (Back just is not caught)
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    try {
      history.pushState({ ...(history.state ?? {}), keypad: true }, '');
      pushed = true;
    } catch { /* sandboxed page: Back simply is not handled */ }
  }

  function dropEntry() {
    pushAfterPop = false;
    if (!pushed) return;
    pushed = false;
    // The address may have changed while the keypad was open (url-sync): keep the newest
    restoreOnPop = { state: stateWithout(), url: location.href };
    history.back();
  }

  window.addEventListener('popstate', () => {
    if (restoreOnPop) {
      const { state, url } = restoreOnPop;
      restoreOnPop = null;
      try { history.replaceState(state, '', url); } catch { /* rate limit */ }
      if (pushAfterPop && current) {
        pushAfterPop = false;
        pushEntry();
      }
      return;
    }
    if (pushed && current) {
      pushed = false;
      const input = current;
      close();
      input.blur();
    }
  });

  // ---------- open and close ----------
  function open(input) {
    const wasOpen = current !== null;
    current = input;
    el.label.textContent = labelFor(input);
    el.dot.textContent = decimalSign();
    confirmMode = '';
    renderPreview();
    if (wasOpen) { // moved from one field to another
      keepVisible();
      return;
    }
    el.pad.classList.add('is-open');
    el.pad.setAttribute('aria-hidden', 'false');
    document.body.classList.add('has-keypad');
    measure();
    pushEntry();
    setTimeout(keepVisible, SLIDE_MS);
  }

  function close() {
    if (!current) return;
    stopRepeat();
    current = null;
    el.pad.classList.remove('is-open', 'is-dragging');
    el.pad.style.transform = '';
    el.pad.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('has-keypad');
    dropEntry();
  }

  /** Closes the keypad and takes the focus off the field. */
  function finish() {
    const input = current;
    close();
    input?.blur();
  }

  /** Puts new text into the field the same way typing would. */
  function write(input, value, caret) {
    input.value = value;
    input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    renderPreview();
  }

  /** "=": the calculation is replaced by its result. */
  function calculate(input) {
    const value = evaluate(input.value);
    if (value == null) {
      if (input.value.trim()) showError();
      return false;
    }
    if (!isExpression(input.value)) return false; // already a plain number
    const text = (optionsOf(input).plain ?? plainNumber)(value);
    write(input, text, text.length);
    return true;
  }

  /** @returns {boolean} whether the key changed anything */
  function press(key) {
    const input = current;
    if (!input) return false;
    if (key === 'done') {
      finish();
      return true;
    }
    if (document.activeElement !== input) input.focus({ preventScroll: true });
    if (key === 'equals') {
      if (confirmMode === 'done') {
        finish();
        return true;
      }
      return calculate(input);
    }
    const next = applyKey(
      { value: input.value, start: input.selectionStart, end: input.selectionEnd },
      key,
      { decimal: decimalSign() }
    );
    if (!next) return false;
    write(input, next.value, next.caret);
    return true;
  }

  /** A key that did nothing gives a small shake instead of silently ignoring the tap. */
  function pressButton(button) {
    const key = button.dataset.key;
    const changed = press(key);
    if (changed) haptic();
    else if (key !== 'back') replayAnimation(button, 'is-rejected');
    return changed;
  }

  // ⌫ deletes on press and keeps deleting, ever faster, while held
  function stopRepeat() {
    clearTimeout(repeatTimer);
    repeatTimer = 0;
    el.back.classList.remove('is-erasing');
  }
  function startRepeat() {
    stopRepeat();
    let every = REPEAT_START_MS;
    const tick = () => {
      if (!press('back')) return stopRepeat();
      el.back.classList.add('is-erasing');
      every = Math.max(REPEAT_MIN_MS, every * REPEAT_SPEEDUP);
      repeatTimer = setTimeout(tick, every);
    };
    repeatTimer = setTimeout(tick, REPEAT_DELAY_MS);
  }

  // Nothing on the keypad may take the focus from the field: the field would
  // lose its caret and the keypad would close.
  el.pad.addEventListener('mousedown', event => event.preventDefault());
  el.pad.addEventListener('pointerdown', event => {
    if (event.target.closest('[data-key]')) event.preventDefault();
    if (event.button === 0 && event.target.closest('[data-key="back"]')) {
      if (press('back')) haptic();
      startRepeat();
    }
  });
  el.back.addEventListener('pointerleave', stopRepeat);
  window.addEventListener('pointerup', stopRepeat);
  window.addEventListener('pointercancel', stopRepeat);

  el.pad.addEventListener('click', event => {
    const button = event.target.closest('[data-key]');
    if (!button) return;
    // ⌫ already acted on press; a keyboard or screen-reader "click" (detail 0) has no press
    if (button.dataset.key === 'back' && event.detail !== 0) return;
    pressButton(button);
  });

  // ---------- drag the keypad down by its top bar to close it ----------
  let drag = null;
  el.grip.addEventListener('pointerdown', event => {
    if (!current || event.button !== 0 || event.target.closest('button')) return;
    event.preventDefault();
    el.grip.setPointerCapture?.(event.pointerId);
    drag = {
      id: event.pointerId, y: event.clientY, lastY: event.clientY,
      lastT: event.timeStamp, velocity: 0, height: el.pad.offsetHeight
    };
  });
  el.grip.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    const dt = event.timeStamp - drag.lastT;
    if (dt > 0) drag.velocity = (event.clientY - drag.lastY) / dt;
    drag.lastY = event.clientY;
    drag.lastT = event.timeStamp;
    const dy = Math.max(0, event.clientY - drag.y);
    if (dy > 0) el.pad.classList.add('is-dragging');
    el.pad.style.transform = `translate(-50%, ${dy}px)`;
  });
  const release = event => {
    if (!drag || event.pointerId !== drag.id) return;
    const { y, lastY, velocity, height } = drag;
    drag = null;
    el.pad.classList.remove('is-dragging');
    el.pad.style.transform = '';
    if (event.type === 'pointerup' && sheetShouldClose({ dy: lastY - y, velocity, height })) finish();
  };
  el.grip.addEventListener('pointerup', release);
  el.grip.addEventListener('pointercancel', release);

  // ---------- a tap outside the field and the keypad closes it ----------
  // Chrome takes the focus away on such a tap by itself, iOS Safari does not.
  // A click (not a touch) is used: scrolling the page to look at the results
  // must not close the keypad. The tap still does what it was meant to.
  document.addEventListener('click', event => {
    if (!current) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (el.pad.contains(target) || target === current || fields.has(target)) return;
    if ([...companions].some(box => box.contains(target))) return;
    if (target.closest('label')?.htmlFor === current.id) return;
    finish();
  }, true);

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && current) finish();
  });

  // Focus that left both the field and the keypad (a screen reader moved it on)
  el.pad.addEventListener('focusout', event => {
    if (current && event.relatedTarget !== current && !el.pad.contains(event.relatedTarget)) close();
  });
  window.addEventListener('resize', () => { if (current) measure(); });

  /**
   * Makes a text field use the keypad on touch screens.
   * @param {HTMLInputElement} input
   * @param {{label?: () => string, format?: (n: number) => string, plain?: (n: number) => string, hint?: () => string}} [options]
   *   label: the title above the keys; format: the "= result" preview; plain: the text "=" puts in the field;
   *   hint: what the amount comes to, shown next to the preview (e.g. "≈ 54,17 USD")
   */
  function attach(input, options = {}) {
    fields.set(input, options);
    if (!enabled) return;
    input.inputMode = 'none'; // no system keyboard on top of this one
    input.addEventListener('focus', () => open(input));
    input.addEventListener('blur', event => {
      const to = event.relatedTarget;
      // A key took the focus (screen readers do that): press() gives it back.
      // Another amount field: the keypad moves over to it without closing.
      if (to && (el.pad.contains(to) || fields.has(to))) return;
      if (current === input) close();
    });
    input.addEventListener('input', () => { if (current === input) renderPreview(); });
  }

  /**
   * Taps inside this element keep the keypad on its field (the currency chips
   * next to the amount: switch the currency and go on typing).
   * @param {HTMLElement} element
   */
  function keepOpenOn(element) {
    companions.add(element);
    // the tap must not take the focus from the field, or the keypad would close
    element.addEventListener('mousedown', event => { if (current) event.preventDefault(); });
  }

  /** The title and the preview again, after the field's currency changed. */
  function refresh() {
    if (!current) return;
    el.label.textContent = labelFor(current);
    renderPreview();
  }

  return { attach, enabled, keepOpenOn, refresh, isOpenOn: input => enabled && current === input };
}
