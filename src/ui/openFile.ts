/**
 * Open… a .vmf from disk, starting in the maps folder where the platform lets the page choose.
 *
 * - Desktop app: the preload (electron/preload.cjs) exposes `window.sheDesktop.openVmf`, a native dialog that
 *   starts in the folder `/api/config` names as `openDir` (the game's mapsrc/, else the editor's maps folder).
 * - Browser with the File System Access API (Chrome, Edge): `showOpenFilePicker` can't be given a path. Its `id`
 *   makes the browser remember the folder this picker last opened from, apart from other file pickers, so after the
 *   first map it starts in that folder. The first time it starts wherever the browser chooses.
 * - Other browsers (Firefox): the hidden `<input type=file>`; the browser decides the folder.
 */

/** A picked map: its file name and text. null when the dialog was cancelled. */
export type PickedVmf = { name: string; text: string } | null;

interface FilePickerHandle { getFile(): Promise<File> }
type ShowOpenFilePicker = (o: {
  id?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}) => Promise<FilePickerHandle[]>;

declare global {
  interface Window {
    /** Set by the desktop app's preload. */
    sheDesktop?: { openVmf(defaultPath: string | null): Promise<PickedVmf> };
  }
}

/** The picker's id: the browser keeps one remembered folder per id and origin. */
export const PICKER_ID = 'she-open-vmf';

/** Asks for a .vmf. `fallback` opens the page's hidden file input (its change handler loads the map). */
export async function pickVmf(fallback: () => void): Promise<PickedVmf | 'fallback'> {
  if (window.sheDesktop) {
    const cfg: { openDir?: string | null } = await fetch('/api/config').then((r) => r.json()).catch(() => ({}));
    return window.sheDesktop.openVmf(cfg.openDir ?? null);
  }
  const show = (window as unknown as { showOpenFilePicker?: ShowOpenFilePicker }).showOpenFilePicker;
  if (!show) {
    fallback();
    return 'fallback';
  }
  try {
    const [handle] = await show({ id: PICKER_ID, types: [{ description: 'Valve map', accept: { 'text/plain': ['.vmf'] } }] });
    const file = await handle.getFile();
    return { name: file.name, text: await file.text() };
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
}
