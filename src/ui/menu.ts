import { h } from './dom.ts';

/** One row of a dropdown menu. */
export interface MenuItem {
  label: string;
  /** Shown on the right, e.g. "Ctrl+S". */
  key?: string;
  /** Grey text on the right, e.g. the active game install. */
  note?: string;
  /** Tooltip. */
  title?: string;
  run?: () => void;
  /** A tick in front; clicking such a row leaves the menu open, so several can be ticked in a row. */
  checked?: () => boolean;
  disabled?: boolean;
  /** Opens a second menu to the right. Read when the row is hovered or opened, so it can load lazily. */
  submenu?: () => MenuEntry[] | Promise<MenuEntry[]>;
}
export type MenuEntry = MenuItem | 'sep' | { head: string };

export interface Dropdown {
  open(): void;
  close(): void;
  readonly isOpen: boolean;
}

/** The open menu's close function: only one menu (with its submenus) is open at a time. */
let closeOpen: (() => void) | null = null;

const isItem = (e: MenuEntry): e is MenuItem => typeof e === 'object' && 'label' in e;

/**
 * A dropdown under `button`. `entries` is read on every open, so the rows show the current state. Keyboard: ↑ ↓ move,
 * → opens a submenu, ← closes it, Enter or Space runs the row, Esc closes. A click outside closes the menu.
 */
export function dropdown(button: HTMLButtonElement, entries: () => MenuEntry[] | Promise<MenuEntry[]>, opts: { align?: 'left' | 'right'; label?: string; className?: string } = {}): Dropdown {
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  const stack: HTMLElement[] = [];
  let token = 0;

  const closeFrom = (level: number) => {
    while (stack.length > level) stack.pop()!.remove();
  };
  const close = () => {
    token++;
    closeFrom(0);
    button.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    if (closeOpen === close) closeOpen = null;
  };

  const place = (menu: HTMLElement, anchor: DOMRect, level: number) => {
    const pad = 6;
    const w = menu.offsetWidth, ht = menu.offsetHeight;
    let x: number, y: number;
    if (level === 0) {
      x = opts.align === 'right' ? anchor.right - w : anchor.left;
      y = anchor.bottom + 4;
    } else {
      x = anchor.right - 2;
      if (x + w > innerWidth - pad) x = anchor.left - w + 2;
      y = anchor.top - 5;
    }
    x = Math.max(pad, Math.min(x, innerWidth - w - pad));
    y = Math.max(pad, Math.min(y, innerHeight - ht - pad));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
  };

  const rows = (menu: HTMLElement) => [...menu.querySelectorAll<HTMLElement>('.dd-item:not([aria-disabled="true"])')];
  const focusRow = (menu: HTMLElement, i: number) => {
    const list = rows(menu);
    if (!list.length) return;
    list[(i + list.length) % list.length].focus();
  };

  const render = async (list: MenuEntry[] | Promise<MenuEntry[]>, anchor: DOMRect, level: number, focusFirst: boolean) => {
    const my = token;
    const items = await list;
    if (my !== token) return;
    closeFrom(level);
    const menu = h('div.dd-menu', { role: 'menu', 'aria-label': level === 0 ? opts.label ?? button.textContent ?? '' : undefined });
    if (opts.className && level === 0) menu.classList.add(opts.className);
    for (const e of items) {
      if (e === 'sep') { menu.append(h('div.dd-sep', { role: 'separator' })); continue; }
      if (!isItem(e)) { menu.append(h('div.dd-head', {}, e.head)); continue; }
      const checkable = !!e.checked;
      const row = h('div.dd-item', {
        role: checkable ? 'menuitemcheckbox' : 'menuitem', tabindex: '-1', title: e.title,
        'aria-disabled': e.disabled ? 'true' : undefined, 'aria-haspopup': e.submenu ? 'menu' : undefined,
      },
      checkable ? h('span.dd-check', {}, e.checked!() ? '✓' : '') : null,
      h('span.dd-label', {}, e.label),
      e.note ? h('span.dd-note', {}, e.note) : null,
      e.key ? h('kbd.dd-key', {}, e.key) : null,
      e.submenu ? h('span.dd-sub', {}, '›') : null);
      if (checkable) row.setAttribute('aria-checked', String(e.checked!()));
      const openSub = (focus: boolean) => {
        if (!e.submenu) return;
        menu.querySelectorAll('.dd-item.hot').forEach((r) => r.classList.remove('hot'));
        row.classList.add('hot');
        void render(e.submenu(), row.getBoundingClientRect(), level + 1, focus);
      };
      const activate = () => {
        if (e.disabled) return;
        if (e.submenu) return openSub(true);
        if (checkable) {
          e.run?.();
          const on = e.checked!();
          row.querySelector('.dd-check')!.textContent = on ? '✓' : '';
          row.setAttribute('aria-checked', String(on));
          return;
        }
        close();
        e.run?.();
      };
      row.addEventListener('click', activate);
      row.addEventListener('mouseenter', () => {
        if (e.disabled) return;
        if (e.submenu) openSub(false);
        else if (stack.length > level + 1) { closeFrom(level + 1); menu.querySelectorAll('.dd-item.hot').forEach((r) => r.classList.remove('hot')); }
      });
      row.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); activate(); }
        else if (ev.key === 'ArrowRight' && e.submenu) { ev.preventDefault(); openSub(true); }
      });
      menu.append(row);
    }
    menu.addEventListener('keydown', (ev) => {
      const list = rows(menu);
      const i = list.indexOf(document.activeElement as HTMLElement);
      if (ev.key === 'ArrowDown') { ev.preventDefault(); focusRow(menu, i + 1); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); focusRow(menu, i < 0 ? -1 : i - 1); }
      else if (ev.key === 'ArrowLeft' && level > 0) {
        ev.preventDefault();
        closeFrom(level);
        const parent = stack[level - 1];
        parent?.querySelector<HTMLElement>('.dd-item.hot')?.focus();
      } else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); close(); button.focus(); }
      else if (ev.key === 'Tab') close();
      // Keys typed in a menu are not tool keys.
      ev.stopPropagation();
    });
    document.body.append(menu);
    stack.push(menu);
    place(menu, anchor, level);
    if (focusFirst) focusRow(menu, 0);
  };

  const open = () => {
    closeOpen?.();
    closeOpen = close;
    token++;
    button.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    void render(entries(), button.getBoundingClientRect(), 0, false);
  };

  button.addEventListener('click', () => (stack.length || button.classList.contains('open') ? close() : open()));
  button.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && !button.classList.contains('open')) {
      e.preventDefault();
      open();
      // Focus the first row once it is drawn.
      requestAnimationFrame(() => stack[0] && focusRow(stack[0], 0));
    }
  });
  document.addEventListener('mousedown', (e) => {
    if (!button.classList.contains('open')) return;
    const t = e.target as Node;
    if (button.contains(t) || stack.some((m) => m.contains(t))) return;
    close();
  }, true);
  window.addEventListener('blur', () => button.classList.contains('open') && close());
  window.addEventListener('resize', () => button.classList.contains('open') && close());
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && button.classList.contains('open')) close();
  });

  return { open, close, get isOpen() { return button.classList.contains('open'); } };
}
