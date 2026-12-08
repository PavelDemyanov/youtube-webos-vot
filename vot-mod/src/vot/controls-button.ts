import yandexSign from './yandex-sign.png';
import toggleOffSign from './translation-off.png';
import toggleOnSign from './translation-on.png';

/** Quick on/off switch for the translation, shown beside the translation menu. */
export type TranslationToggle = {
  isOn: () => boolean;
  toggle: () => void;
};

/** ui.ts fires this whenever the translation state may have changed. */
export const TRANSLATION_STATE_EVENT = 'ytaf-vot-translation-state';

// One OK press can arrive both as Enter and as a click (synthesized by Cobalt or
// sent by the Magic Remote pointer), in either order: it activates once.
const KEY_CLICK_WINDOW_MS = 600;
// A held OK repeats every ~100-200 ms. A longer gap is a new press even when
// the remote never sent the release of the previous one.
const ENTER_RELEASE_TIMEOUT_MS = 600;
// One press of the Magic Remote can arrive both as OK and as a pointer click.
// Nobody switches translation on and off again within this time on purpose.
const TOGGLE_DEBOUNCE_MS = 350;

/** The translation menu and switch live in YouTube's transport controls and share their visibility. */
export function installTranslationButton(
  openTranslation: () => void,
  translationToggle: TranslationToggle
): () => void {
  let buttons: HTMLButtonElement[] = [];
  const slots: HTMLSpanElement[] = [];
  const icons: HTMLImageElement[] = [];
  let mountedHost: Element | null = null;
  let observer: MutationObserver | null = null;
  let settingsFocus: HTMLElement | null = null;
  let settings: HTMLElement | null = null;
  let enterDownOn: HTMLButtonElement | null = null;
  let lastEnterAt = 0;
  // The Enter press went to our button: its keypress and release are ours too.
  let enterOwned = false;
  let lastActivation: {
    button: HTMLButtonElement;
    at: number;
    byKey: boolean;
  } | null = null;
  let lastToggleAt = -Infinity;
  // The button under the Magic Remote cursor and the focus it took from YouTube.
  let hovered: HTMLButtonElement | null = null;
  let hoverFocus: HTMLButtonElement | null = null;
  let focusBeforeHover: HTMLElement | null = null;
  const refreshToggle = () => {
    const button = buttons[1];
    const image = icons[1];
    if (!button || !image) return;
    const on = translationToggle.isOn();
    const src = on ? toggleOnSign : toggleOffSign;
    if (image.getAttribute('src') !== src) image.src = src;
    const label = on ? 'Перевод включён' : 'Перевод выключен';
    if (button.title !== label) {
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(on));
      button.classList.toggle('ytaf-vot-controls-button--on', on);
    }
  };
  const alignWithSettings = () => {
    if (!settings || !settingsFocus || !buttons.length) return;
    const nativeIcon = settings.querySelector('yt-icon') as HTMLElement | null;
    const nativeBox = settingsFocus.getBoundingClientRect();
    const iconBox = nativeIcon?.getBoundingClientRect();
    // Hidden/rebuilding controls have no geometry yet. Retry on the next mount.
    if (nativeBox.width <= 0 || nativeBox.height <= 0) return;
    const layout = window.getComputedStyle(settings);
    const glyphSize =
      iconBox && iconBox.width > 0 && iconBox.height > 0
        ? Math.min(iconBox.width, iconBox.height)
        : Math.min(nativeBox.width, nativeBox.height) * 0.5;
    // Only zero-height slots take part in YouTube's inline row. Absolute hit
    // targets cannot enlarge the pill through the HTML button's baseline.
    buttons.forEach((button, index) => {
      const slot = slots[index]!;
      slot.style.width = button.style.width = `${nativeBox.width}px`;
      slot.style.marginLeft = layout.marginLeft;
      slot.style.marginRight = layout.marginRight;
      button.style.height = `${nativeBox.height}px`;
      const image = button.firstElementChild as HTMLElement;
      image.style.width = image.style.height = `${glyphSize}px`;
      image.style.marginLeft = image.style.marginTop = `${-glyphSize / 2}px`;
    });
    // Read the reference after all widths are applied, including on remount.
    const reference =
      nativeIcon && iconBox && iconBox.height > 0
        ? nativeIcon.getBoundingClientRect()
        : settingsFocus.getBoundingClientRect();
    buttons.forEach((button) => {
      const box = button.getBoundingClientRect();
      const difference =
        reference.top + reference.height / 2 - box.top - box.height / 2;
      if (Math.abs(difference) > 0.25) {
        button.style.top = `${(parseFloat(button.style.top) || 0) + difference}px`;
      }
    });
  };
  const focusable = (element: Element | null): HTMLElement | null =>
    element &&
    ((element.querySelector(
      'ytlr-button, yt-button-container, button, [tabindex]'
    ) || element) as HTMLElement);
  const restoreNativeFocus = () => {
    if (settingsFocus && document.body.contains(settingsFocus))
      settingsFocus.focus();
  };
  const activate = (index: number) => {
    if (index === 0) {
      // YouTube's focus manager does not know our custom buttons. Menus must
      // remember a native control as their return target, including D-pad entry.
      restoreNativeFocus();
      openTranslation();
      return;
    }
    // The switch opens nothing: focus stays on it so OK can switch back.
    const now = Date.now();
    if (now - lastToggleAt < TOGGLE_DEBOUNCE_MS) return;
    lastToggleAt = now;
    translationToggle.toggle();
    refreshToggle();
  };
  const ownButton = (target: EventTarget | null): HTMLButtonElement | null => {
    for (let node = target as Node | null; node; node = node.parentNode) {
      const index = buttons.indexOf(node as HTMLButtonElement);
      if (index >= 0) return buttons[index]!;
    }
    return null;
  };
  // YouTube hides its transport controls without removing them.
  const shown = (button: HTMLElement) => {
    if (!document.body.contains(button)) return false;
    for (
      let node: Element | null = button;
      node && node !== document.body;
      node = node.parentElement
    ) {
      const style = window.getComputedStyle(node);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0'
      )
        return false;
    }
    return true;
  };
  // The same press as an Enter and as a click, in either order.
  const duplicate = (button: HTMLButtonElement, byKey: boolean, now: number) =>
    !!lastActivation &&
    lastActivation.button === button &&
    lastActivation.byKey !== byKey &&
    now - lastActivation.at < KEY_CLICK_WINDOW_MS;
  const onKey = (event: KeyboardEvent) => {
    if (!buttons.length || !document.body.contains(buttons[0]!)) return;
    const active = document.activeElement;
    let index = buttons.indexOf(active as HTMLButtonElement);
    if (event.keyCode === 13) {
      // Some Magic Remotes send OK as Enter to the focused element. YouTube may
      // still hold that focus (play/pause) while the cursor is on our button.
      if (index < 0 && hovered && shown(hovered))
        index = buttons.indexOf(hovered);
      if (index < 0) {
        enterDownOn = null;
        enterOwned = false;
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      const button = buttons[index]!;
      const now = Date.now();
      const held =
        enterDownOn === button &&
        (event.repeat || now - lastEnterAt < ENTER_RELEASE_TIMEOUT_MS);
      lastEnterAt = now;
      enterDownOn = button;
      enterOwned = true;
      if (held || duplicate(button, true, now)) return;
      lastActivation = { button, at: now, byKey: true };
      activate(index);
      return;
    }
    enterDownOn = null;
    // A D-pad key hides the cursor: focus decides again, not the last hover.
    hovered = hoverFocus = null;
    let next: HTMLElement | null = null;
    if (
      event.keyCode === 37 &&
      settingsFocus &&
      (active === settingsFocus || settingsFocus.contains(active))
    ) {
      next = buttons[buttons.length - 1]!;
    } else if (index >= 0) {
      if ((event.keyCode === 38 || event.keyCode === 40) && settingsFocus) {
        // Forward vertical navigation from a native target. A hidden custom
        // focused button would otherwise strand YouTube's D-pad navigation.
        event.preventDefault();
        event.stopImmediatePropagation();
        restoreNativeFocus();
        const forwarded = new KeyboardEvent('keydown', {
          key: event.keyCode === 38 ? 'ArrowUp' : 'ArrowDown',
          keyCode: event.keyCode,
          bubbles: true,
          cancelable: true
        });
        Object.defineProperty(forwarded, '__ytafSynthetic', { value: true });
        settingsFocus.dispatchEvent(forwarded);
        return;
      }
      if (event.keyCode === 39) next = buttons[index + 1] || settingsFocus;
      else if (event.keyCode === 37)
        next =
          buttons[index - 1] ||
          focusable(slots[0]!.previousElementSibling) ||
          settingsFocus;
    }
    if (next) {
      event.preventDefault();
      event.stopImmediatePropagation();
      next.focus();
    }
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.keyCode !== 13) return;
    enterDownOn = null;
    if (!enterOwned) return;
    enterOwned = false;
    // YouTube never saw this press: its release must not play/pause either,
    // also after the menu button moved focus away.
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onKeyPress = (event: KeyboardEvent) => {
    if (!enterOwned || (event.keyCode !== 13 && event.charCode !== 13)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const resetEnter = () => {
    enterDownOn = null;
  };
  const onPointerMove = (event: Event) => {
    const target = event.target as Node | null;
    // Hiding the cursor (a D-pad press) can report a move on the page itself.
    if (
      !target ||
      target === document ||
      target === document.documentElement ||
      target === document.body
    )
      return;
    const button = ownButton(target);
    if (button) {
      hovered = button;
      if (document.activeElement !== button) {
        const active = document.activeElement as HTMLElement | null;
        if (!ownButton(active))
          focusBeforeHover = active && active !== document.body ? active : null;
        hoverFocus = button;
        button.focus();
      }
      return;
    }
    if (!hovered) return;
    hovered = null;
    const left = hoverFocus;
    hoverFocus = null;
    if (!left || document.activeElement !== left) return;
    // OK goes to the focused element: hand it back to the native control under
    // the cursor, or to the one YouTube had before.
    const native = (target as Element).closest?.(
      'button, [tabindex], [role="button"]'
    ) as HTMLElement | null;
    const next = native || focusBeforeHover;
    if (next && document.body.contains(next)) next.focus();
    else left.blur();
  };
  // A press on our button must not reach YouTube: its player would take it
  // as a press on the video. Cobalt may also leave window out of the event
  // path, so the buttons listen to their own clicks too.
  const onPointerPress = (event: Event) => {
    const button = ownButton(event.target);
    if (!button) return;
    event.stopImmediatePropagation();
    if (event.type === 'mousedown' || event.type === 'pointerdown') resetEnter();
    if (event.type !== 'click') return;
    event.preventDefault();
    const now = Date.now();
    if (duplicate(button, false, now)) return;
    lastActivation = { button, at: now, byKey: false };
    activate(buttons.indexOf(button));
  };
  const pointerMoves = ['mousemove', 'mouseover', 'pointermove', 'pointerover'];
  const pointerPresses = [
    'pointerdown',
    'mousedown',
    'pointerup',
    'mouseup',
    'click'
  ];
  const intact = (host: Element | null) =>
    !!host &&
    document.body.contains(host) &&
    buttons.length === 2 &&
    buttons.every(
      (button, index) =>
        host.contains(slots[index]!) &&
        button.parentNode === slots[index] &&
        icons[index]?.parentNode === button
    ) &&
    !!settings &&
    host.contains(settings) &&
    !!settingsFocus &&
    settings.contains(settingsFocus);
  const observe = () =>
    observer?.observe(document.body, { childList: true, subtree: true });
  const mount = () => {
    const controls = document.querySelector(
      'yt-focus-container[idomkey="controls"]'
    );
    const actions = document.querySelector('ytlr-player-actions-container');
    const host = actions || controls;
    if (!host || !document.body.contains(host)) return;
    if (intact(host)) {
      alignWithSettings();
      refreshToggle();
      return;
    }
    // Incremental DOM drops unknown children when YouTube redraws on focus.
    // Reattach the same buttons/images in the mutation microtask, before paint,
    // instead of leaving them absent until the one-second fallback timer.
    observer?.disconnect();
    try {
      const candidates = host.querySelectorAll('[aria-label], [title]');
      settings = null;
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i]!;
        const label =
          candidate.getAttribute('aria-label') ||
          candidate.getAttribute('title') ||
          '';
        if (/^(настройки|settings)$/i.test(label.trim())) {
          settings = (candidate.closest(
            'ytlr-button-renderer, ytlr-settings-button'
          ) || candidate) as HTMLElement;
          break;
        }
      }
      settingsFocus = focusable(settings);
      if (!buttons.length) {
        buttons = ['Меню перевода', 'Перевод выключен'].map((label, index) => {
          const slot = document.createElement('span');
          slot.className = 'ytaf-vot-control-slot';
          slots.push(slot);
          const button = document.createElement('button');
          button.type = 'button';
          button.tabIndex = 0;
          button.className = `ytaf-vot-controls-button${index ? ' ytaf-vot-toggle-button' : ''}`;
          button.title = label;
          button.setAttribute(
            'aria-label',
            index ? label : 'Настройки перевода'
          );
          if (index) button.setAttribute('aria-pressed', 'false');
          const image = document.createElement('img');
          image.src = index ? toggleOffSign : yandexSign;
          image.alt = '';
          image.className = 'ytaf-vot-control-logo';
          image.setAttribute('aria-hidden', 'true');
          icons.push(image);
          button.addEventListener('click', onPointerPress);
          return button;
        });
      }
      buttons.forEach((button, index) => {
        const slot = slots[index]!;
        if (icons[index]!.parentNode !== button)
          button.appendChild(icons[index]!);
        if (button.parentNode !== slot) slot.appendChild(button);
        if (settings?.parentNode && host.contains(settings))
          settings.parentNode.insertBefore(slot, settings);
        else host.appendChild(slot);
      });
      mountedHost = host;
      alignWithSettings();
      refreshToggle();
    } finally {
      observe();
    }
  };
  observer = new MutationObserver(() => {
    if (!intact(mountedHost)) mount();
  });
  observe();
  mount();
  const timer = setInterval(mount, 1000);
  window.addEventListener('ytaf-page-update', mount);
  window.addEventListener('resize', alignWithSettings);
  window.addEventListener('ytaf-options-closed', restoreNativeFocus);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('keypress', onKeyPress, true);
  window.addEventListener('blur', resetEnter);
  document.addEventListener('mousedown', resetEnter, true);
  pointerMoves.forEach((type) =>
    window.addEventListener(type, onPointerMove, true)
  );
  pointerPresses.forEach((type) =>
    window.addEventListener(type, onPointerPress, true)
  );
  window.addEventListener(TRANSLATION_STATE_EVENT, refreshToggle);
  return () => {
    clearInterval(timer);
    observer?.disconnect();
    window.removeEventListener('ytaf-page-update', mount);
    window.removeEventListener('resize', alignWithSettings);
    window.removeEventListener('ytaf-options-closed', restoreNativeFocus);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('keypress', onKeyPress, true);
    window.removeEventListener('blur', resetEnter);
    document.removeEventListener('mousedown', resetEnter, true);
    pointerMoves.forEach((type) =>
      window.removeEventListener(type, onPointerMove, true)
    );
    pointerPresses.forEach((type) =>
      window.removeEventListener(type, onPointerPress, true)
    );
    window.removeEventListener(TRANSLATION_STATE_EVENT, refreshToggle);
    slots.forEach((slot) => slot.remove());
  };
}
