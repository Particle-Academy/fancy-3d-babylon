/**
 * BabylonJS adapter for `@particle-academy/fancy-3d`.
 *
 * Each widget kind paints onto a 2D HTMLCanvasElement that is uploaded to a
 * Babylon `DynamicTexture`, which is then applied to a plane mesh sized to
 * the widget's pixel rect. Edges become line meshes between node centers.
 *
 * `@babylonjs/core` is an OPTIONAL peer dependency — only consumers building
 * 3D scenes need to install it.
 */
// Granular @babylonjs/core imports (not the barrel) so consumers' bundlers
// tree-shake to just what we use — the bare "@babylonjs/core" barrel pulls the
// whole ~6MB engine into the vendor chunk. Each non-".pure" module self-applies
// its runtime side effects (Babylon 7+ design), so behaviour is unchanged.
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Mesh } from "@babylonjs/core/Meshes/mesh";
import type { Scene as BJScene } from "@babylonjs/core/scene";
import type {
  AdapterContext,
  Scene,
  SceneNode,
  WidgetAdapter,
  WidgetSpec,
} from "@particle-academy/fancy-3d";
import { PX_PER_UNIT, nodeSize, sceneBounds as coreSceneBounds } from "@particle-academy/fancy-3d";

import { TEX_SCALE, paintWidget } from "./painters";
export { TEX_SCALE, paintWidget } from "./painters";

/** Scene px to world units: the core's one unit scale, shared with every renderer. */
const WORLD_SCALE = 1 / PX_PER_UNIT;


/* ------------------------------------------------------------------ */
/* Adapter                                                             */
/* ------------------------------------------------------------------ */

export interface BabylonAdapterDeps {
  scene3D: BJScene;
  /** Pixel size for the widget (the scene node's `size` field). */
  sizeFor(spec: WidgetSpec): { w: number; h: number };
}

export function createBabylonAdapter(deps: BabylonAdapterDeps): WidgetAdapter<Mesh> {
  return {
    render(spec: WidgetSpec, ctx: AdapterContext): Mesh {
      const { w, h } = deps.sizeFor(spec);
      const tex = new DynamicTexture(`tex-${ctx.nodeId}`, { width: w * TEX_SCALE, height: h * TEX_SCALE }, deps.scene3D, true);
      tex.hasAlpha = true;
      // Babylon plane UVs run V=0 at the bottom; canvas Y runs top-to-bottom.
      // Without this flip, painted content appears upside down on the mesh.
      tex.vScale = -1;
      tex.vOffset = 1;
      const c = tex.getContext() as CanvasRenderingContext2D;
      c.scale(TEX_SCALE, TEX_SCALE);
      paintWidget(c, spec, w, h, ctx.selected);
      tex.update(false);

      const mat = new StandardMaterial(`mat-${ctx.nodeId}`, deps.scene3D);
      mat.diffuseTexture = tex;
      mat.emissiveTexture = tex;
      mat.emissiveColor = new Color3(1, 1, 1);
      mat.disableLighting = false;
      mat.useAlphaFromDiffuseTexture = true;

      const plane = MeshBuilder.CreatePlane(`node-${ctx.nodeId}`, { width: w * WORLD_SCALE, height: h * WORLD_SCALE }, deps.scene3D);
      plane.material = mat;
      plane.metadata = { nodeId: ctx.nodeId, kind: spec.kind };
      return plane;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Layout helpers                                                      */
/* ------------------------------------------------------------------ */

/**
 * "3D Desktop" layout — wraps the scene's 2D positions onto a partial
 * cylinder facing the camera. DOM `x` becomes angle around the cylinder,
 * DOM `y` becomes height.
 */
export function placeOnCylinder(node: SceneNode, mesh: Mesh, bounds: { minX: number; maxX: number; minY: number; maxY: number }, opts: { radius?: number; arc?: number } = {}) {
  const radius = opts.radius ?? 6;
  const arc = opts.arc ?? Math.PI * 0.9; // ~160°
  const rangeX = bounds.maxX - bounds.minX || 1;
  const rangeY = bounds.maxY - bounds.minY || 1;
  const { w, h } = nodeSize(node);
  const cx = (node.position.x + w / 2 - bounds.minX) / rangeX;
  const cy = (node.position.y + h / 2 - bounds.minY) / rangeY;
  const angle = (cx - 0.5) * arc;
  const height = (0.5 - cy) * 6;
  mesh.position = new Vector3(Math.sin(angle) * radius, height, Math.cos(angle) * radius);
  // Rotate the plane around Y so its FRONT face (default plane normal: +Z)
  // points outward — toward the orbiting camera. Babylon's `lookAt` aimed
  // the back of the plane at the target, which read as mirrored text.
  mesh.rotation = new Vector3(0, angle, 0);
}

/**
 * The box around a scene's nodes, in scene px, with the core's default node
 * size for a node that has none. It used to assume 200 x 120 here while the
 * core and the DOM renderer used 240 x 150, so one scene had two extents.
 */
export function sceneBounds(scene: Scene) {
  // An empty scene has no extent, and saying so is the only safe answer: an
  // inverted infinite box would centre every layout on NaN, which renders as
  // nothing, so an empty scene and a broken one would look identical.
  return coreSceneBounds(scene) ?? { minX: 0, maxX: 0, minY: 0, maxY: 0 };
}


export * from "./primitives";

export * from "./layouts";
