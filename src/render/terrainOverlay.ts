import { DoubleSide, ShaderMaterial } from 'three';
import { WALK_ALL, WALK_MAX } from '../edit/terrain.ts';

/**
 * Drawn over terrain while it is being shaped: colours for where units can walk (slopes everyone walks are green,
 * those only small units manage yellow, those nobody does red; flat ground keeps its look), and contour lines with
 * shading, which show the height in the top view.
 */
export const CONTOUR_STEP = 32;

export interface TerrainView { walk: boolean; contours: boolean }

export function terrainOverlayMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    name: 'terrain overlay', transparent: true, depthWrite: false, side: DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    uniforms: { walk: { value: 0 }, contours: { value: 0 }, step32: { value: CONTOUR_STEP } },
    vertexShader: 'varying vec3 vPos; void main() { vPos = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform float walk, contours, step32;
      varying vec3 vPos;
      vec4 over(vec4 top, vec4 under) {
        float a = top.a + under.a * (1.0 - top.a);
        return a < 0.001 ? vec4(0.0) : vec4((top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a, a);
      }
      void main() {
        vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos)));
        if (n.z < 0.0) n = -n;
        float deg = degrees(acos(clamp(n.z, 0.0, 1.0)));
        vec4 c = vec4(0.0);
        if (walk > 0.5) {
          c = deg > ${WALK_MAX.toFixed(1)} + 0.01 ? vec4(0.85, 0.16, 0.12, 0.6)
            : deg > ${WALK_ALL.toFixed(1)} ? vec4(0.95, 0.72, 0.08, 0.55)
            : vec4(0.25, 0.75, 0.35, 0.28 * smoothstep(2.0, 10.0, deg));
        }
        if (contours > 0.5) {
          float shade = dot(n, normalize(vec3(-0.5, 0.5, 0.75))) - 0.728;
          c = over(shade > 0.0 ? vec4(1.0, 1.0, 1.0, min(0.5, shade * 1.4)) : vec4(0.0, 0.0, 0.0, min(0.6, -shade * 1.4)), c);
          float w = fwidth(vPos.z);
          if (w > 0.0005) {
            float off = abs(fract(vPos.z / step32 - 0.5) - 0.5) * step32 / w;
            c = over(vec4(1.0, 0.75, 0.35, clamp(1.4 - off, 0.0, 1.0) * clamp(step32 / (w * 4.0), 0.0, 1.0) * 0.9), c);
          }
        }
        if (c.a < 0.004) discard;
        gl_FragColor = c;
      }`,
  });
}
