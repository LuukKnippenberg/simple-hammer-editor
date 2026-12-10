import type { Editor } from '../editor.ts';

/** Mirror mode: what is done to the ground on one side of the map also happens on the other, so it stays fair. */

/** Turn: half a turn about the middle. X: left and right (across a north-south line). Y: top and bottom. */
export type MirrorMode = 'off' | 'turn' | 'x' | 'y';

/** A mirror about a point: the same place for the other player. */
export class Mirror {
  readonly mode: MirrorMode;
  readonly x: number;
  readonly y: number;

  constructor(mode: MirrorMode, middle: { x: number; y: number }) {
    this.mode = mode;
    this.x = middle.x;
    this.y = middle.y;
  }

  /** A direction, mirrored. */
  turn(dx: number, dy: number): [number, number] {
    return [this.mode === 'turn' || this.mode === 'x' ? -dx : dx, this.mode === 'turn' || this.mode === 'y' ? -dy : dy];
  }

  /** A place, mirrored. */
  place(x: number, y: number): [number, number] {
    const [dx, dy] = this.turn(x - this.x, y - this.y);
    return [this.x + dx, this.y + dy];
  }
}

/** The middle of the map: of the map boundary, or of the terrain when there is none. */
export function mapMiddle(editor: Editor): { x: number; y: number } {
  const boundary = editor.doc.entities.find((e) => e.classname === 'func_map_boundary' && e.solids.length > 0);
  const solids = boundary?.solids ?? editor.doc.worldEntity.solids.filter((s) => s.isDisplacement);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of solids) {
    const b = editor.world.solidBounds(s);
    if (!b) continue;
    x0 = Math.min(x0, b.min.x); y0 = Math.min(y0, b.min.y); x1 = Math.max(x1, b.max.x); y1 = Math.max(y1, b.max.y);
  }
  return x0 <= x1 ? { x: Math.round((x0 + x1) / 2), y: Math.round((y0 + y1) / 2) } : { x: 0, y: 0 };
}
