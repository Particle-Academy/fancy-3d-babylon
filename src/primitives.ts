/**
 * 3D shape primitives for `@particle-academy/fancy-3d`.
 *
 * A primitive is a Babylon mesh that can host UI content on its surface —
 * either a flat color, a freeform 2D paint callback, or a `WidgetSpec`
 * rendered through the same painters as the Babylon adapter.
 *
 * Every primitive returns a `Mesh`, ready to position in your scene.
 */
import { Color3 } from "@babylonjs/core/Maths/math.color";
import { Vector3, Vector4 } from "@babylonjs/core/Maths/math.vector";
import { DynamicTexture } from "@babylonjs/core/Materials/Textures/dynamicTexture";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import { SubMesh } from "@babylonjs/core/Meshes/subMesh";
import type { Scene } from "@babylonjs/core/scene";
import type { SceneTheme, WidgetSpec } from "@particle-academy/fancy-3d";
import { PX_PER_UNIT, scenePalette } from "@particle-academy/fancy-3d";
import { TEX_SCALE, paintWidget } from "./painters";
import { defaultColor, hex6 } from "./default-colors";

export type PaintFn = (ctx: CanvasRenderingContext2D, width: number, height: number) => void;

export type SurfaceContent =
  | { type: "color"; color: string }
  | { type: "paint"; paint: PaintFn; pixelWidth?: number; pixelHeight?: number; transparent?: boolean }
  | {
      type: "widget";
      widget: WidgetSpec;
      /** The widget's size in scene px. Defaults to the world size at `PX_PER_UNIT`. */
      pixelWidth?: number;
      pixelHeight?: number;
      selected?: boolean;
      /** Card theme. Default: the page's mode, as the DOM renderer reads it. */
      theme?: SceneTheme | "auto";
    };

/** Texture px per world unit when a surface is sized from world dimensions:
 *  the core's one unit scale, so a painted widget is laid out at its scene
 *  size (sharpness comes from TEX_SCALE, not from a bigger layout). */
const DEFAULT_DENSITY = PX_PER_UNIT;
const MAX_TEXTURE_AXIS = 1024;

function autoPixelSize(worldWidth: number, worldHeight: number, density = DEFAULT_DENSITY) {
  let w = Math.max(96, Math.round(worldWidth * density));
  let h = Math.max(96, Math.round(worldHeight * density));
  const scale = Math.min(1, MAX_TEXTURE_AXIS / Math.max(w, h));
  if (scale < 1) {
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  return { w, h };
}

/** The element whose theme tokens apply to a scene: the canvas it is drawn on. */
const canvasOf = (scene: Scene) => scene.getEngine().getRenderingCanvas();

interface SurfaceTexture {
  material: StandardMaterial;
  texture: DynamicTexture | null;
}

function buildSurface(
  scene: Scene,
  name: string,
  surface: SurfaceContent,
  autoSize?: { worldWidth: number; worldHeight: number }
): SurfaceTexture {
  const mat = new StandardMaterial(`${name}-mat`, scene);
  mat.specularColor = new Color3(0.05, 0.05, 0.05);

  if (surface.type === "color") {
    const color = Color3.FromHexString(hex6(surface.color) ?? surface.color);
    mat.diffuseColor = color;
    mat.emissiveColor = color.scale(0.15);
    return { material: mat, texture: null };
  }

  let w = surface.pixelWidth;
  let h = surface.pixelHeight;
  if ((w == null || h == null) && autoSize) {
    const auto = autoPixelSize(autoSize.worldWidth, autoSize.worldHeight);
    w = w ?? auto.w;
    h = h ?? auto.h;
  }
  w = w ?? 512;
  h = h ?? 512;
  const tex = new DynamicTexture(`${name}-tex`, { width: w * TEX_SCALE, height: h * TEX_SCALE }, scene, true);
  // Babylon plane UVs run V=0 at the bottom; canvas Y runs top-to-bottom.
  tex.vScale = -1;
  tex.vOffset = 1;
  if (surface.type === "paint" && surface.transparent) {
    tex.hasAlpha = true;
  }
  if (surface.type === "widget") {
    tex.hasAlpha = true;
  }
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.scale(TEX_SCALE, TEX_SCALE);
  if (surface.type === "paint") {
    surface.paint(ctx, w, h);
  } else {
    paintWidget(ctx, surface.widget, w, h, surface.selected ?? false, { theme: surface.theme });
  }
  tex.update(false);

  // UI surfaces are unlit, so a painted card shows its palette's exact colours
  // whatever the scene lighting: the same choice the three.js adapter makes
  // with MeshBasicMaterial. Lit, a white card came out grey on one side and
  // blown out on the other, which no longer matched the DOM card.
  // With lighting disabled, StandardMaterial's colour is emissiveColor PLUS the
  // emissive texture (diffuse contributes nothing without lights), so the
  // colour must be black for the texture to show as itself. Alpha comes from
  // the same texture through opacityTexture.
  mat.disableLighting = true;
  mat.diffuseColor = new Color3(0, 0, 0);
  mat.specularColor = new Color3(0, 0, 0);
  mat.emissiveColor = new Color3(0, 0, 0);
  mat.emissiveTexture = tex;
  if (tex.hasAlpha) mat.opacityTexture = tex;

  return { material: mat, texture: tex };
}

/* ------------------------------------------------------------------ */
/* Panel — flat 2D plane with one surface                              */
/* ------------------------------------------------------------------ */

export interface PanelOpts {
  scene: Scene;
  name?: string;
  width: number;
  height: number;
  surface: SurfaceContent;
  /** Babylon sideOrientation. Use `Mesh.DOUBLESIDE` for panels you want visible
   *  from both directions (e.g. self-luminous screens). Default is FRONTSIDE. */
  sideOrientation?: number;
}

export function createPanel(opts: PanelOpts): Mesh {
  const name = opts.name ?? "panel";
  const m = MeshBuilder.CreatePlane(name, {
    width: opts.width,
    height: opts.height,
    sideOrientation: opts.sideOrientation,
    // DOUBLESIDE only: Babylon reuses the front's UVs on the back, which mirrors text.
    backUVs: new Vector4(1, 0, 0, 1),
  }, opts.scene);
  const { material } = buildSurface(opts.scene, name, opts.surface, {
    worldWidth: opts.width,
    worldHeight: opts.height,
  });
  m.material = material;
  return m;
}

/* ------------------------------------------------------------------ */
/* Billboard — panel that can be set to always face the camera         */
/* ------------------------------------------------------------------ */

export interface BillboardOpts extends PanelOpts {
  /** When true, mesh.billboardMode = ALL — always faces the camera. */
  faceCamera?: boolean;
}

export function createBillboard(opts: BillboardOpts): Mesh {
  const m = createPanel({ ...opts, name: opts.name ?? "billboard" });
  if (opts.faceCamera) {
    m.billboardMode = Mesh.BILLBOARDMODE_ALL;
  }
  return m;
}

/* ------------------------------------------------------------------ */
/* Building — rectangular box with optional facade texture             */
/* ------------------------------------------------------------------ */

export interface BuildingOpts {
  scene: Scene;
  name?: string;
  width: number;
  height: number;
  depth: number;
  /** Surface applied to all 6 faces (cheap path). */
  surface?: SurfaceContent;
  /** Per-face surfaces; missing faces use `surface`, else `--fancy-3d-building` or a default grey. */
  faces?: Partial<Record<BoxFace, SurfaceContent>>;
}

/** Babylon box face indices (CreateBox): 0=front (-Z), 1=back (+Z), 2=right (+X), 3=left (-X), 4=top (+Y), 5=bottom (-Y). */
export type BoxFace = "front" | "back" | "right" | "left" | "top" | "bottom";

const BOX_FACE_ORDER: BoxFace[] = ["front", "back", "right", "left", "top", "bottom"];

export function createBuilding(opts: BuildingOpts): Mesh {
  const name = opts.name ?? "building";
  // If only a single uniform surface is given, take the cheap path.
  if (opts.surface && !opts.faces) {
    const box = MeshBuilder.CreateBox(name, { width: opts.width, height: opts.height, depth: opts.depth }, opts.scene);
    const { material } = buildSurface(opts.scene, name, opts.surface, {
      worldWidth: opts.width,
      worldHeight: opts.height,
    });
    box.material = material;
    return box;
  }

  // Per-face surfaces: one material per face, each painted at that face's own
  // size. (This used to paint every face into a fixed 256 x 256 cell of one
  // atlas, so a widget on a wide card was squeezed into a square and then
  // stretched back out: skewed text and a crowded layout.)
  const faceSize: Record<BoxFace, [number, number]> = {
    front: [opts.width, opts.height],
    back: [opts.width, opts.height],
    right: [opts.depth, opts.height],
    left: [opts.depth, opts.height],
    top: [opts.width, opts.depth],
    bottom: [opts.width, opts.depth],
  };
  const multi = new MultiMaterial(`${name}-mat`, opts.scene);
  BOX_FACE_ORDER.forEach((face) => {
    const surface = opts.faces?.[face] ?? opts.surface ?? { type: "color", color: defaultColor("building", canvasOf(opts.scene)) };
    const [worldWidth, worldHeight] = faceSize[face];
    multi.subMaterials.push(buildSurface(opts.scene, `${name}-${face}`, surface, { worldWidth, worldHeight }).material);
  });

  const box = MeshBuilder.CreateBox(name, {
    width: opts.width,
    height: opts.height,
    depth: opts.depth,
    wrap: true,
  }, opts.scene);
  // CreateBox emits its faces in BOX_FACE_ORDER, 4 vertices and 6 indices each.
  box.subMeshes = [];
  const vertices = box.getTotalVertices();
  BOX_FACE_ORDER.forEach((_, i) => new SubMesh(i, 0, vertices, i * 6, 6, box));
  box.material = multi;
  return box;
}

/* ------------------------------------------------------------------ */
/* Pillar — alias for a tall narrow building                           */
/* ------------------------------------------------------------------ */

export interface PillarOpts {
  scene: Scene;
  name?: string;
  thickness: number;
  height: number;
  surface?: SurfaceContent;
}

export function createPillar(opts: PillarOpts): Mesh {
  return createBuilding({
    scene: opts.scene,
    name: opts.name ?? "pillar",
    width: opts.thickness,
    depth: opts.thickness,
    height: opts.height,
    surface: opts.surface,
  });
}

/* ------------------------------------------------------------------ */
/* Cylinder — tube with content wrapping the side                      */
/* ------------------------------------------------------------------ */

export interface CylinderOpts {
  scene: Scene;
  name?: string;
  radius: number;
  height: number;
  surface: SurfaceContent;
  tessellation?: number;
}

export function createCylinder(opts: CylinderOpts): Mesh {
  const name = opts.name ?? "cylinder";
  const m = MeshBuilder.CreateCylinder(name, {
    diameter: opts.radius * 2,
    height: opts.height,
    tessellation: opts.tessellation ?? 48,
  }, opts.scene);
  const { material } = buildSurface(opts.scene, name, opts.surface, {
    worldWidth: opts.radius * 2 * Math.PI,
    worldHeight: opts.height,
  });
  m.material = material;
  return m;
}

/* ------------------------------------------------------------------ */
/* CurvedPanel — a partial cylindrical sheet (like a wraparound ad)    */
/* ------------------------------------------------------------------ */

export interface CurvedPanelOpts {
  scene: Scene;
  name?: string;
  width: number; // arc length
  height: number;
  arc: number; // radians spanned
  surface: SurfaceContent;
  tessellation?: number;
}

export function createCurvedPanel(opts: CurvedPanelOpts): Mesh {
  const name = opts.name ?? "curved-panel";
  const radius = opts.width / opts.arc;
  // Build by creating a partial cylinder (arc fraction) with no caps.
  const tess = opts.tessellation ?? 48;
  const fullCircleSegments = Math.max(8, Math.ceil((tess * (Math.PI * 2)) / opts.arc));
  const m = MeshBuilder.CreateCylinder(name, {
    diameter: radius * 2,
    height: opts.height,
    tessellation: fullCircleSegments,
    arc: opts.arc / (Math.PI * 2),
    cap: Mesh.NO_CAP,
    sideOrientation: Mesh.DOUBLESIDE,
  }, opts.scene);
  const { material } = buildSurface(opts.scene, name, opts.surface, {
    worldWidth: opts.width,
    worldHeight: opts.height,
  });
  m.material = material;
  return m;
}

/* ------------------------------------------------------------------ */
/* Sphere — full sphere with equirectangular surface                   */
/* ------------------------------------------------------------------ */

export interface SphereOpts {
  scene: Scene;
  name?: string;
  diameter: number;
  surface: SurfaceContent;
  segments?: number;
}

export function createSphere(opts: SphereOpts): Mesh {
  const name = opts.name ?? "sphere";
  const m = MeshBuilder.CreateSphere(name, { diameter: opts.diameter, segments: opts.segments ?? 32 }, opts.scene);
  const { material } = buildSurface(opts.scene, name, opts.surface, {
    worldWidth: opts.diameter * Math.PI,
    worldHeight: opts.diameter * Math.PI / 2,
  });
  m.material = material;
  return m;
}

/* ------------------------------------------------------------------ */
/* Disc — flat disc/circle                                             */
/* ------------------------------------------------------------------ */

export interface DiscOpts {
  scene: Scene;
  name?: string;
  radius: number;
  surface: SurfaceContent;
  tessellation?: number;
}

export function createDisc(opts: DiscOpts): Mesh {
  const name = opts.name ?? "disc";
  const m = MeshBuilder.CreateDisc(name, { radius: opts.radius, tessellation: opts.tessellation ?? 64 }, opts.scene);
  const { material } = buildSurface(opts.scene, name, opts.surface, {
    worldWidth: opts.radius * 2,
    worldHeight: opts.radius * 2,
  });
  m.material = material;
  return m;
}

/* ------------------------------------------------------------------ */
/* Card3D — an extruded panel (gives panels physical depth)            */
/* ------------------------------------------------------------------ */

export interface Card3DOpts {
  scene: Scene;
  name?: string;
  width: number;
  height: number;
  /** Extrusion depth. Defaults to a thin 0.06 — like real foam-board signage. */
  depth?: number;
  /** Surface for the front face (the visible UI). */
  front: SurfaceContent;
  /** Surface for the side and back faces. Defaults to the theme's card edge. */
  edge?: SurfaceContent;
  /** Theme for a widget front and the default edge. Default: the page's mode. */
  theme?: SceneTheme | "auto";
}

export function createCard3D(opts: Card3DOpts): Mesh {
  const name = opts.name ?? "card3d";
  const depth = opts.depth ?? 0.06;
  const edge = opts.edge ?? { type: "color" as const, color: scenePalette(opts.theme).edge };
  const front: SurfaceContent =
    opts.front.type === "widget" && opts.theme && !opts.front.theme ? { ...opts.front, theme: opts.theme } : opts.front;
  return createBuilding({
    scene: opts.scene,
    name,
    width: opts.width,
    height: opts.height,
    depth,
    faces: {
      front,
      back: edge,
      top: edge,
      bottom: edge,
      left: edge,
      right: edge,
    },
  });
}

/* ------------------------------------------------------------------ */
/* Sign — a panel mounted on a post                                     */
/* ------------------------------------------------------------------ */

export interface SignOpts {
  scene: Scene;
  name?: string;
  /** Panel dimensions. */
  width: number;
  height: number;
  /** How tall the post is (from ground to bottom of panel). */
  postHeight?: number;
  /** Post thickness (square cross-section). */
  postThickness?: number;
  /** Panel surface (color, paint, or widget). */
  surface: SurfaceContent;
  /** Post color. Defaults to `--fancy-3d-sign-post`, else a dark grey. */
  postColor?: string;
}

export interface SignResult {
  /** Group containing the panel + post, parented at ground level. */
  root: Mesh;
  panel: Mesh;
  post: Mesh;
}

export function createSign(opts: SignOpts): SignResult {
  const name = opts.name ?? "sign";
  const postHeight = opts.postHeight ?? 1.4;
  const postThickness = opts.postThickness ?? 0.12;
  const postColor = opts.postColor ?? defaultColor("signPost", canvasOf(opts.scene));

  const root = new Mesh(`${name}-root`, opts.scene);

  const panel = createBillboard({
    scene: opts.scene,
    name: `${name}-panel`,
    width: opts.width,
    height: opts.height,
    surface: opts.surface,
    // A plane faces -Z and <Stage>'s default camera is at +Z.
    sideOrientation: Mesh.DOUBLESIDE,
  });
  panel.position = new Vector3(0, postHeight + opts.height / 2, 0);
  panel.parent = root;

  const post = MeshBuilder.CreateBox(`${name}-post`, {
    width: postThickness,
    height: postHeight,
    depth: postThickness,
  }, opts.scene);
  post.position = new Vector3(0, postHeight / 2, 0);
  const postMat = new StandardMaterial(`${name}-post-mat`, opts.scene);
  postMat.diffuseColor = Color3.FromHexString(postColor);
  post.material = postMat;
  post.parent = root;

  return { root, panel, post };
}

/* ------------------------------------------------------------------ */
/* Monitor — a 3D display: extruded bezel + recessed screen face       */
/* ------------------------------------------------------------------ */

export interface MonitorOpts {
  scene: Scene;
  name?: string;
  width: number;
  height: number;
  /** Front-to-back depth of the display chassis. Defaults to 0.18. */
  depth?: number;
  /** Bezel color. Defaults to `--fancy-3d-monitor-bezel`, else near-black. */
  bezel?: string;
  /** Screen surface — color, paint, or widget. */
  screen: SurfaceContent;
  /** Optional kickstand height — when set, the monitor sits on a base. */
  standHeight?: number;
}

export interface MonitorResult {
  root: Mesh;
  body: Mesh;
  screen: Mesh;
  stand?: Mesh;
}

export function createMonitor(opts: MonitorOpts): MonitorResult {
  const name = opts.name ?? "monitor";
  const depth = opts.depth ?? 0.18;
  const bezelColor = opts.bezel ?? defaultColor("bezel", canvasOf(opts.scene));

  const root = new Mesh(`${name}-root`, opts.scene);

  // Body — extruded bezel
  const body = MeshBuilder.CreateBox(`${name}-body`, {
    width: opts.width,
    height: opts.height,
    depth,
  }, opts.scene);
  const bodyMat = new StandardMaterial(`${name}-body-mat`, opts.scene);
  bodyMat.diffuseColor = Color3.FromHexString(bezelColor);
  bodyMat.specularColor = new Color3(0.08, 0.08, 0.08);
  body.material = bodyMat;
  body.parent = root;

  // Screen face — sits flush at the front (+Z) face of the bezel.
  // Babylon's default plane has its visible face on -Z (per the docs:
  // "default plane faces the negative Z direction"). The default
  // ArcRotateCamera sits at +Z, so we need the screen's visible face to
  // point +Z. `BACKSIDE` orientation flips visibility from -Z to +Z without
  // rotating the plane (which would also mirror the texture). The screen
  // sits 0.001 in front of the body's +Z face so it's not occluded.
  const screenInset = 0.04;
  const screenW = opts.width - screenInset * 2;
  const screenH = opts.height - screenInset * 2;
  // Use a very thin extruded card for the screen face. This delegates to
  // createBuilding's per-face Box atlas, which handles UV orientation
  // correctly out of the box (a flat Plane's UVs render mirrored from the
  // default camera angle without orientation gymnastics).
  const screen = createCard3D({
    scene: opts.scene,
    name: `${name}-screen`,
    width: screenW,
    height: screenH,
    depth: 0.01,
    front: opts.screen,
    edge: { type: "color", color: bezelColor },
  });
  screen.position = new Vector3(0, 0, depth / 2 + 0.005);
  screen.parent = root;

  let stand: Mesh | undefined;
  if (opts.standHeight && opts.standHeight > 0) {
    stand = MeshBuilder.CreateBox(`${name}-stand`, {
      width: opts.width * 0.3,
      height: opts.standHeight,
      depth: depth * 1.5,
    }, opts.scene);
    stand.position = new Vector3(0, -opts.height / 2 - opts.standHeight / 2, 0);
    stand.material = bodyMat;
    stand.parent = root;
  }

  return { root, body, screen, stand };
}

/* ------------------------------------------------------------------ */
/* Decal — project a 2D pattern onto another mesh's surface            */
/* ------------------------------------------------------------------ */

export interface DecalOpts {
  scene: Scene;
  name?: string;
  /** The mesh to project the decal onto. */
  target: Mesh;
  /** World-space position the projector sits at. */
  position: Vector3;
  /** Direction the projector points. Defaults to -Z. */
  normal?: Vector3;
  /** Size of the decal box. */
  size: { width: number; height: number; depth?: number };
  /** Rotation around the projection axis (radians). */
  angle?: number;
  /** Surface to project. */
  surface: SurfaceContent;
}

/**
 * Projects a SurfaceContent onto `target`'s geometry. The decal conforms to
 * the underlying surface — useful for signage on curved walls, logos on
 * irregular terrain, graffiti on cylindrical surfaces, etc.
 */
export function createDecal(opts: DecalOpts): Mesh {
  const name = opts.name ?? "decal";
  const normal = opts.normal ?? new Vector3(0, 0, -1);
  const size = new Vector3(opts.size.width, opts.size.height, opts.size.depth ?? 1);

  const decal = MeshBuilder.CreateDecal(name, opts.target, {
    position: opts.position,
    normal,
    size,
    angle: opts.angle,
  });

  const { material } = buildSurface(opts.scene, name, opts.surface, {
    worldWidth: opts.size.width,
    worldHeight: opts.size.height,
  });
  // Decals need transparency to show the underlying mesh through their borders.
  if ("hasAlpha" in (material as StandardMaterial)) {
    (material as StandardMaterial).useAlphaFromDiffuseTexture = true;
  }
  decal.material = material;
  return decal;
}

/* ------------------------------------------------------------------ */
/* Helper: paint a widget onto a fresh DynamicTexture (escape hatch)   */
/* ------------------------------------------------------------------ */

export function createWidgetTexture(
  scene: Scene,
  name: string,
  widget: WidgetSpec,
  pixelWidth: number,
  pixelHeight: number,
  selected = false,
  theme?: SceneTheme | "auto"
): DynamicTexture {
  const tex = new DynamicTexture(name, { width: pixelWidth * TEX_SCALE, height: pixelHeight * TEX_SCALE }, scene, true);
  tex.vScale = -1;
  tex.vOffset = 1;
  tex.hasAlpha = true;
  const ctx = tex.getContext() as CanvasRenderingContext2D;
  ctx.scale(TEX_SCALE, TEX_SCALE);
  paintWidget(ctx, widget, pixelWidth, pixelHeight, selected, { theme });
  tex.update(false);
  return tex;
}
