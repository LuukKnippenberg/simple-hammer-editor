import type { Editor } from '../editor.ts';
import { fitGround } from '../edit/fitGround.ts';
import type { Footprint } from '../edit/footprints.ts';
import type { GroundTool } from '../edit/groundTool.ts';
import type { MapSolid } from '../vmf/map.ts';
import { h, toast } from './dom.ts';

/** Fit ground: brings the ground to the height of what is selected. `solids`: the brushes it is made of by hand. */
export function fitGroundButton(editor: Editor, prints: () => (Footprint | null)[], solids: MapSolid[] = []): HTMLElement {
  return h('button.fit-ground', {
    title: 'Cuts and fills the terrain to this, with banks every unit can walk (one undo step). The ground under other roads and buildings stays, unless the Ground tool\'s lock is off',
    onclick: () => {
      const n = fitGround(editor, prints().filter((f): f is Footprint => !!f), (editor.tools.tools.ground as GroundTool).lock, solids);
      toast(editor.container, n === null ? 'No terrain under this (Ground tool: turn the floor into terrain)' : n ? 'Fitted the ground · one undo step' : 'The ground fits already');
    },
  }, 'Fit ground');
}
