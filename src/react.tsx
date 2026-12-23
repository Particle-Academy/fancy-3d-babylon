/**
 * `<Stage>` and `<Monitor>` — declarative React API for fancy-3d.
 *
 *   <Stage>
 *     <Monitor position={[0, 2, 0]} width={4} height={2.5}>
 *       <Card>...real react-fancy components...</Card>
 *     </Monitor>
 *   </Stage>
 *
 * `<Stage>` owns the Babylon engine + scene + render loop and exposes them
 * via context. `<Monitor>` builds a bezel mesh, projects its world-space
 * corners to screen space each frame, and renders its children into a
 * positioned DOM overlay. Children are real React: full interactivity,
 * accessibility, and styling — no canvas-rasterized snapshot.

 * Renamed from `<Screen>` in v0.3.0 to free the name for
 * `@particle-academy/fancy-screens`'s `<Screen>` (containerized application
 * surface). The behavior here is unchanged.
 *
 * Tradeoffs of mount mode (vs. painted texture):
 * - Pro: live, interactive, perfect text rendering.
 * - Con: HTML overlay always renders on top of the WebGL canvas; depth
 *   sorting against other 3D objects is approximate (we hide the overlay
 *   when the mesh is behind the camera or fully occluded by frustum).
 */
// Granular @babylonjs/core imports (not the barrel) for tree-shaking; each
// non-".pure" module self-applies its side effects (camera inputs, shaders,
// engine extensions), so `attachControl` / rendering behave exactly as before.
import { ArcRotateCamera } from "@babylonjs/core/Cameras/arcRotateCamera";
import { Color3, Color4 } from "@babylonjs/core/Maths/math.color";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight";
import { Engine } from "@babylonjs/core/Engines/engine";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { MeshBuilder } from "@babylonjs/core/Meshes/meshBuilder";
import { Scene as BJScene } from "@babylonjs/core/scene";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import type { Camera } from "@babylonjs/core/Cameras/camera";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useImperativeHandle,
  useState,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import {
  FIT_PADDING,
  scenePalette,
  fitZoom,
  frameScene,
  resolveSceneTheme,
  sceneBounds,
  sceneToWorld,
  type Scene as FancyScene,
  type SceneNode,
  type SceneTheme,
  type WorldPlacement,
} from "@particle-academy/fancy-3d";
import {
  FullscreenButton,
  FullscreenContext,
  useFullscreen,
  useFullscreenContext,
  type FullscreenButtonPlacement,
  type FullscreenChangeMeta,
  type FullscreenLabels,
  type FullscreenMode,
} from "@particle-academy/fancy-3d/fullscreen";
import { createCard3D, createPanel } from "./primitives";
import { defaultColor, defaultColorCss, hex6 } from "./default-colors";

/* ------------------------------------------------------------------ */
/* 2D perspective transform — maps a unit rectangle to a 4-point quad */
/* via a 3x3 homography, packed into a CSS matrix3d for transform.    */
/* ------------------------------------------------------------------ */

type Mat3 = [number, number, number, number, number, number, number, number, number];

function adj3(m: Mat3): Mat3 {
  return [
    m[4] * m[8] - m[5] * m[7], m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4],
    m[5] * m[6] - m[3] * m[8], m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
    m[3] * m[7] - m[4] * m[6], m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3],
  ];
}

function multmm(a: Mat3, b: Mat3): Mat3 {
  const c: number[] = new Array(9);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let cij = 0;
      for (let k = 0; k < 3; k++) cij += a[3 * i + k] * b[3 * k + j];
      c[3 * i + j] = cij;
    }
  }
  return c as Mat3;
}

function multmv(m: Mat3, v: [number, number, number]): [number, number, number] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

function basisToPoints(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, x4: number, y4: number): Mat3 {
  const m: Mat3 = [x1, x2, x3, y1, y2, y3, 1, 1, 1];
  const v = multmv(adj3(m), [x4, y4, 1]);
  return multmm(m, [v[0], 0, 0, 0, v[1], 0, 0, 0, v[2]]);
}

/** Compute a homography that maps (0,0)→p1, (w,0)→p2, (w,h)→p3, (0,h)→p4. */
function quadToQuad(
  w: number, h: number,
  x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, x4: number, y4: number
): Mat3 {
  const s = basisToPoints(0, 0, w, 0, w, h, 0, h);
  const d = basisToPoints(x1, y1, x2, y2, x3, y3, x4, y4);
  const t = multmm(d, adj3(s));
  // Normalize so t[8] is 1
  const n = t[8];
  for (let i = 0; i < 9; i++) t[i] /= n;
  return t;
}

/** Pack a 3x3 homography into a CSS matrix3d() string. */
function matrix3dString(t: Mat3): string {
  return `matrix3d(${t[0]}, ${t[3]}, 0, ${t[6]}, ${t[1]}, ${t[4]}, 0, ${t[7]}, 0, 0, 1, 0, ${t[2]}, ${t[5]}, 0, ${t[8]})`;
}

/* ------------------------------------------------------------------ */
/* Stage context                                                       */
/* ------------------------------------------------------------------ */

interface StageContextValue {
  engine: Engine;
  scene: BJScene;
  /** The HTML <canvas> the engine renders into — its bounding rect anchors overlays. */
  canvas: HTMLCanvasElement;
  /** Subscribe to per-frame ticks. Returns an unsubscribe fn. */
  onFrame(cb: () => void): () => void;
  /** The DOM container that screen overlays mount into. */
  overlayRoot: HTMLDivElement;
}

const StageContext = createContext<StageContextValue | null>(null);

/**
 * Render-buffer px to CSS px, per axis, for projecting a Monitor's corners onto
 * its DOM overlay. It is the buffer's own ratio to the canvas's CSS box, never
 * `devicePixelRatio` (the engine does not adapt to the device ratio, so the two
 * differ on every HiDPI screen).
 */
export function overlayScale(renderW: number, renderH: number, cssW: number, cssH: number): [number, number] {
  return [renderW > 0 && cssW > 0 ? cssW / renderW : 1, renderH > 0 && cssH > 0 ? cssH / renderH : 1];
}

/** A Stage background: a CSS hex colour, or `"transparent"`. */
export function clearColorOf(color: string): Color4 {
  if (color === "transparent") return new Color4(0, 0, 0, 0);
  const hex = hex6(color);
  const c = Color4.FromHexString(hex ? `${hex}ff` : color);
  return new Color4(c.r, c.g, c.b, 1);
}

export function useStage(): StageContextValue {
  const ctx = useContext(StageContext);
  if (!ctx) throw new Error("useStage() must be called inside <Stage>");
  return ctx;
}

/* ------------------------------------------------------------------ */
/* Stage                                                               */
/* ------------------------------------------------------------------ */

export interface StageProps {
  children?: ReactNode;
  /** Initial camera radius. Defaults to 10. */
  cameraRadius?: number;
  /** Initial camera target. Defaults to (0, 1.5, 0). */
  cameraTarget?: [number, number, number];
  /** Initial camera alpha (horizontal angle). Defaults to π/2. */
  cameraAlpha?: number;
  /** Initial camera beta (vertical angle). Defaults to π/2.4. */
  cameraBeta?: number;
  /** Background clear color (CSS hex), or `"transparent"` to show the page behind the canvas. Defaults to `--fancy-3d-stage-bg`, else a near-black. */
  clearColor?: string;
  /** Disable the default lights / camera if you want to set your own. */
  bare?: boolean;
  /** Callback after the scene is created — set up custom cameras, lights, meshes. */
  onReady?: (scene: BJScene) => void;
  /**
   * Things to draw over the scene, inside the Stage root: breadcrumbs, a fact
   * card, a toolbar. They go full screen with the Stage. The layer passes
   * pointer events through to the canvas except on its direct children.
   */
  overlay?: ReactNode;
  /** Controlled full screen: the Stage root (canvas, Monitors, overlay) goes full screen. */
  fullscreen?: boolean;
  defaultFullscreen?: boolean;
  /** Every requested change: `source` is `"user"` (button, Esc), `"api"` (the handle) or `"browser"` (left the browser's full screen). */
  onFullscreenChange?: (fullscreen: boolean, meta: FullscreenChangeMeta) => void;
  fullscreenLabels?: Partial<FullscreenLabels>;
  /** The full-screen toggle: shown by default (bottom right); `false` hides it, a corner moves it. */
  fullscreenButton?: boolean | Exclude<FullscreenButtonPlacement, "inline">;
  ref?: Ref<StageHandle>;
  className?: string;
  style?: CSSProperties;
}

/** The Stage's handle (`ref`): full screen from code or an agent. */
export interface StageHandle {
  /** Enter or leave full screen; reported with source `"api"`. */
  setFullscreen(on: boolean): void;
  toggleFullscreen(): void;
  getFullscreen(): { fullscreen: boolean; mode: FullscreenMode | null };
  /** The Stage root (`[data-fancy-3d-stage]`). */
  readonly root: HTMLDivElement | null;
}

/**
 * Keyboard focus ring for the Stage canvas. The canvas is focusable (the camera
 * controls attach to it) and carries an inline `outline: none`, which beats any
 * stylesheet outline — so the ring is a box-shadow, a separate property. Inset,
 * because the Stage container clips overflow. Shipped as a scoped `<style>`
 * rather than Tailwind classes: consumers are not guaranteed to scan this
 * package's dist, and a class nobody generates is a ring nobody sees.
 */
const STAGE_FOCUS_CSS =
  "[data-fancy-3d-canvas]:focus-visible { box-shadow: inset 0 0 0 2px var(--fancy-focus, var(--color-blue-500, #3b82f6)); }" +
  " :where(.dark, [data-theme=\"dark\"]) [data-fancy-3d-canvas]:focus-visible { box-shadow: inset 0 0 0 2px var(--fancy-focus-dark, var(--color-blue-400, #60a5fa)); }" +
  " [data-fancy-3d-stage-overlay] > * { pointer-events: auto; }";

export function Stage({
  children,
  cameraRadius = 10,
  cameraTarget = [0, 1.5, 0],
  cameraAlpha = Math.PI / 2,
  cameraBeta = Math.PI / 2.4,
  clearColor,
  bare = false,
  onReady,
  overlay,
  fullscreen,
  defaultFullscreen,
  onFullscreenChange,
  fullscreenLabels,
  fullscreenButton = true,
  ref,
  className,
  style,
}: StageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [stage, setStage] = useState<StageContextValue | null>(null);
  // Full screen takes the Stage root, so the Monitors and the overlay come along.
  // Inside a viewer that owns full screen (fancy-graph's GraphView3D) the
  // Stage's own hook stays inert and the outer controller is used.
  const outer = useFullscreenContext();
  const own = useFullscreen(containerRef, { fullscreen, defaultFullscreen, onFullscreenChange, labels: fullscreenLabels, enabled: outer === null });
  const fs = outer ?? own;
  const fsRef = useRef(fs);
  fsRef.current = fs;
  useImperativeHandle(
    ref,
    () => ({
      setFullscreen: (on) => fsRef.current.setFullscreen(on, { source: "api" }),
      toggleFullscreen: () => fsRef.current.toggle({ source: "api" }),
      getFullscreen: () => ({ fullscreen: fsRef.current.fullscreen, mode: fsRef.current.mode }),
      get root() {
        return containerRef.current;
      },
    }),
    [],
  );
  const buttonPlacement = fullscreenButton === true ? "bottom-right" : fullscreenButton === false ? null : fullscreenButton;

  useEffect(() => {
    const canvas = canvasRef.current;
    const overlay = overlayRef.current;
    if (!canvas || !overlay) return;

    // loseContextOnDispose: dispose() then releases the WebGL context too, rather
    // than leaving it alive until GC (Chrome keeps 16 and evicts the oldest).
    const engine = new Engine(canvas, true, { stencil: true, preserveDrawingBuffer: true, loseContextOnDispose: true });
    const scene = new BJScene(engine);
    scene.clearColor = clearColorOf(clearColor ?? defaultColor("stage", canvas));

    if (!bare) {
      const cam = new ArcRotateCamera(
        "fancy3d-cam",
        cameraAlpha,
        cameraBeta,
        cameraRadius,
        new Vector3(...cameraTarget),
        scene
      );
      cam.attachControl(canvas, true);
      cam.lowerRadiusLimit = 1;
      cam.upperRadiusLimit = 80;
      cam.wheelDeltaPercentage = 0.01;
      cam.upperBetaLimit = Math.PI / 2 - 0.05;

      const hemi = new HemisphericLight("fancy3d-hemi", new Vector3(0, 1, 0), scene);
      hemi.intensity = 0.7;
      hemi.diffuse = new Color3(0.7, 0.78, 1);
      hemi.groundColor = new Color3(0.1, 0.1, 0.18);

      const dir = new DirectionalLight("fancy3d-dir", new Vector3(-0.4, -1, -0.6), scene);
      dir.intensity = 0.6;
    }

    onReady?.(scene);

    const frameSubs = new Set<() => void>();
    scene.onBeforeRenderObservable.add(() => {
      frameSubs.forEach((cb) => cb());
    });

    engine.runRenderLoop(() => scene.render());
    const handleResize = () => engine.resize();
    window.addEventListener("resize", handleResize);
    // The window is not the only thing that resizes the canvas: the expanded
    // full-screen fallback and any host layout change resize the container alone.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(handleResize);
    if (containerRef.current) ro?.observe(containerRef.current);

    setStage({
      engine,
      scene,
      canvas,
      overlayRoot: overlay,
      onFrame(cb) {
        frameSubs.add(cb);
        return () => frameSubs.delete(cb);
      },
    });

    return () => {
      window.removeEventListener("resize", handleResize);
      ro?.disconnect();
      engine.dispose();
      setStage(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <FullscreenContext.Provider value={fs}>
    <div
      ref={containerRef}
      className={className}
      style={{ position: "relative", overflow: "hidden", ...style }}
      data-fancy-3d-stage=""
    >
      <style data-fancy-3d-stage-css="">{STAGE_FOCUS_CSS}</style>
      <canvas
        ref={canvasRef}
        style={{ display: "block", width: "100%", height: "100%", outline: "none" }}
        tabIndex={0}
        data-fancy-3d-canvas=""
      />
      <div
        ref={overlayRef}
        style={{ position: "absolute", inset: 0, pointerEvents: "none" }}
        data-fancy-3d-overlay-root=""
      />
      {stage && <StageContext.Provider value={stage}>{children}</StageContext.Provider>}
      {overlay != null && (
        <div data-fancy-3d-stage-overlay="" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
          {stage ? <StageContext.Provider value={stage}>{overlay}</StageContext.Provider> : overlay}
        </div>
      )}
      {buttonPlacement && !outer && <FullscreenButton controller={fs} placement={buttonPlacement} />}
    </div>
    </FullscreenContext.Provider>
  );
}

/* ------------------------------------------------------------------ */
/* Monitor — interactive mount point on a 3D mesh                      */
/* ------------------------------------------------------------------ */

export interface MonitorProps {
  children?: ReactNode;
  /** World-space center of the screen. */
  position: [number, number, number];
  /** Mesh dimensions in world units. */
  width: number;
  height: number;
  /** Y-axis rotation in radians. */
  rotationY?: number;
  /** Bezel color. Defaults to `--fancy-3d-monitor-bezel`, else a near-black frame. */
  bezel?: string;
  /** Bezel thickness in world units. Defaults to 0.06; 0 draws no bezel. */
  bezelThickness?: number;
  /**
   * Background color visible behind the React content, or `"transparent"`
   * when the content brings its own surface (a rounded card): the pane is then
   * not drawn, so nothing square shows around the content's corners. Defaults
   * to `--fancy-3d-monitor-bg`, else a near-black.
   */
  background?: string;
  /** Design-time pixel width for the children. Defaults to `width * 360`. */
  pixelWidth?: number;
  /** Design-time pixel height for the children. Defaults to `height * 360`. */
  pixelHeight?: number;
  /** Optional name on the Babylon mesh. */
  name?: string;
}

export function Monitor({
  children,
  position,
  width,
  height,
  rotationY = 0,
  bezel,
  bezelThickness = 0.06,
  background,
  pixelWidth,
  pixelHeight,
  name = "screen",
}: MonitorProps) {
  const stage = useStage();
  const meshRef = useRef<Mesh | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  // Design-time pixel size for the children. The matrix3d transform maps
  // this unit rectangle onto the projected mesh quad each frame.
  const innerSize = useRef({
    w: pixelWidth ?? Math.max(120, Math.round(width * 360)),
    h: pixelHeight ?? Math.max(80, Math.round(height * 360)),
  });

  // Build the bezel + invisible projection-target plane.
  useEffect(() => {
    const { scene } = stage;
    let bezelMesh: Mesh | null = null;
    if (bezelThickness > 0) {
      bezelMesh = MeshBuilder.CreateBox(`${name}-bezel`, {
        width: width + bezelThickness * 2,
        height: height + bezelThickness * 2,
        depth: bezelThickness,
      }, scene);
      bezelMesh.position = new Vector3(position[0], position[1], position[2]);
      bezelMesh.rotation.y = rotationY;
      const bezelMat = new StandardMaterial(`${name}-bezel-mat`, scene);
      bezelMat.diffuseColor = Color3.FromHexString(bezel ?? defaultColor("bezel", stage.canvas));
      bezelMat.specularColor = new Color3(0.05, 0.05, 0.05);
      bezelMesh.material = bezelMat;
    }
    const transparent = background === "transparent";

    // Inner pane the overlay tracks. Its background fills behind the React
    // overlay (in case the overlay is briefly mispositioned); the React
    // children are stamped on top.
    const pane = MeshBuilder.CreatePlane(`${name}-pane`, { width, height, sideOrientation: Mesh.DOUBLESIDE }, scene);
    pane.position = new Vector3(position[0], position[1], position[2]);
    pane.rotation.y = rotationY;
    // The bezel's "front" face is on +Z (default camera sits on +Z). Offset
    // the pane forward of that face so the React HTML overlay lines up with
    // the visible front of the bezel rather than its hidden back.
    const forward = new Vector3(0, 0, 1);
    const rot = Matrix.RotationY(rotationY);
    const offset = Vector3.TransformNormal(forward.scale(bezelThickness / 2 + 0.001), rot);
    pane.position.addInPlace(offset);
    const paneMat = new StandardMaterial(`${name}-pane-mat`, scene);
    const paneColor = Color3.FromHexString(transparent ? "#000000" : (background ?? defaultColor("monitor", stage.canvas)));
    paneMat.diffuseColor = paneColor;
    paneMat.emissiveColor = paneColor.scale(0.4);
    pane.material = paneMat;
    // A transparent Monitor still needs its pane as the projection target; it is just not drawn.
    pane.isVisible = !transparent;
    pane.metadata = { fancy3d: "screen", screenName: name };
    meshRef.current = pane;

    return () => {
      pane.dispose();
      bezelMesh?.dispose();
      meshRef.current = null;
    };
  }, [stage, name, width, height, bezel, bezelThickness, background, position, rotationY]);

  // Each frame: project the four mesh corners and apply the matrix3d
  // transform that maps the inner div's local pixel space to the projected
  // quad. Imperative — no React re-render per frame.
  useEffect(() => {
    const unsub = stage.onFrame(() => {
      const mesh = meshRef.current;
      const overlay = overlayRef.current;
      if (!mesh || !overlay) return;
      const cam = stage.scene.activeCamera;
      if (!cam) return;
      const engine = stage.engine;
      const renderW = engine.getRenderWidth();
      const renderH = engine.getRenderHeight();
      const viewport = cam.viewport.toGlobal(renderW, renderH);
      const tm = stage.scene.getTransformMatrix();
      const identity = Matrix.Identity();
      // computeWorldMatrix, not getWorldMatrix: a hidden pane is skipped by the
      // render loop, so its cached matrix would never be refreshed.
      const wm = mesh.computeWorldMatrix(true);

      const halfW = width / 2;
      const halfH = height / 2;
      // Mesh-local corners ordered: top-left, top-right, bottom-right, bottom-left.
      // Babylon's plane: +Y is up in world (when not rotated around X), so
      // mesh-local +Y = top.
      const localCorners = [
        new Vector3(-halfW, halfH, 0),  // top-left
        new Vector3(halfW, halfH, 0),   // top-right
        new Vector3(halfW, -halfH, 0),  // bottom-right
        new Vector3(-halfW, -halfH, 0), // bottom-left
      ];
      const worldCorners = localCorners.map((v) => Vector3.TransformCoordinates(v, wm));

      // Edge-on cull only — hide overlay when the panel is nearly perpendicular
      // to the camera ray (where the projected quad collapses and matrix3d
      // becomes singular). The matrix3d transform handles both front and
      // back side rendering naturally, so we don't strictly cull by side.
      const camPos = cam.globalPosition;
      const right = worldCorners[1].subtract(worldCorners[0]);
      const up = worldCorners[0].subtract(worldCorners[3]);
      const normal = Vector3.Cross(up, right).normalize();
      const center = worldCorners[0].add(worldCorners[2]).scale(0.5);
      const toCam = camPos.subtract(center).normalize();
      const facing = Math.abs(Vector3.Dot(normal, toCam));

      const projected = worldCorners.map((c) => Vector3.Project(c, identity, tm, viewport));
      const inFrustum = projected.every((p) => p.z >= 0 && p.z <= 1);
      const visible = inFrustum && facing > 0.05;

      if (!visible) {
        if (overlay.style.display !== "none") overlay.style.display = "none";
        return;
      }

      // Depth-sort overlays: nearer-to-camera panels stack above farther ones.
      // Without this, DOM document order decides stacking and side screens
      // can render on top of the center screen even when 3D depth says
      // otherwise. NDC z is 0 at the near plane and 1 at the far plane, so
      // closer-to-camera = smaller z = higher z-index.
      const avgZ = (projected[0].z + projected[1].z + projected[2].z + projected[3].z) / 4;
      const depthZIndex = Math.round(Math.max(0, Math.min(1, 1 - avgZ)) * 100000);
      const zStr = String(depthZIndex);
      if (overlay.style.zIndex !== zStr) overlay.style.zIndex = zStr;

      // Projected points are in render-buffer px; the overlay is in CSS px.
      // The ratio between them is the buffer's, NOT devicePixelRatio: this
      // engine does not adapt to the device ratio, so dividing by dpr shrank
      // every overlay on a HiDPI screen and slid it onto its neighbours.
      const [sx, sy] = overlayScale(renderW, renderH, stage.canvas.clientWidth, stage.canvas.clientHeight);
      const w0 = innerSize.current.w;
      const h0 = innerSize.current.h;
      const t = quadToQuad(
        w0, h0,
        projected[0].x * sx, projected[0].y * sy,
        projected[1].x * sx, projected[1].y * sy,
        projected[2].x * sx, projected[2].y * sy,
        projected[3].x * sx, projected[3].y * sy
      );

      if (overlay.style.display !== "block") overlay.style.display = "block";
      overlay.style.transform = matrix3dString(t);
    });
    return unsub;
  }, [stage, width, height]);

  // Mount the overlay into the stage's overlay root.
  useLayoutEffect(() => {
    const el = overlayRef.current;
    if (!el) return;
    if (el.parentElement !== stage.overlayRoot) {
      stage.overlayRoot.appendChild(el);
    }
    return () => {
      if (el.parentElement === stage.overlayRoot) {
        stage.overlayRoot.removeChild(el);
      }
    };
  }, [stage]);

  return (
    <div
      ref={overlayRef}
      data-fancy-3d-screen={name}
      style={{
        position: "absolute",
        left: 0,
        top: 0,
        width: innerSize.current.w,
        height: innerSize.current.h,
        transformOrigin: "0 0",
        pointerEvents: "auto",
        overflow: "hidden",
        background: background ?? defaultColorCss("monitor"),
        borderRadius: background === "transparent" ? 0 : 4,
        display: "none",
      }}
    >
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* SceneView — a fancy-3d Scene, as the DOM renderer shows it          */
/* ------------------------------------------------------------------ */

export interface SceneViewProps {
  /** The scene: the same JSON the DOM `<Canvas>` renders. */
  scene: FancyScene;
  /** Card theme. Default `"auto"`: the page's mode, read as react-fancy (and so the DOM renderer) reads it. */
  theme?: SceneTheme | "auto";
  /**
   * The canvas behind the cards: `"theme"` (default) for the palette's canvas
   * colour, `"transparent"` to show the host's own background (so a page that
   * styles its DOM canvas shows the same surface here), or a CSS hex colour.
   */
  background?: "theme" | "transparent" | (string & {});
  /** Swing the camera around the scene, in radians; positive moves it to the viewer's right. */
  yaw?: number;
  /**
   * Mount a node as LIVE React on a `<Monitor>` instead of a painted card:
   * return its content (e.g. `domAdapter.render(node.widget, ...)`), or
   * nothing to paint it. Live content is sized to the node, so it lays out
   * exactly as it does in the DOM.
   */
  live?: (node: SceneNode) => ReactNode | null | undefined;
  /**
   * Draw the DOM `<Canvas showGrid gridStyle="dots">` dot grid behind the
   * cards, at the same size, colour and offset, so the surface matches too.
   */
  showGrid?: boolean;
  /** Grid spacing in scene px. Defaults to 20, as `<Canvas>`. */
  gridSize?: number;
  /** Rendered inside the Stage, so they can `useStage()` to add their own meshes or drive the camera. */
  children?: ReactNode;
  /** Card thickness in world units. Defaults to 0: flat cards, as the DOM draws them. A thickness extrudes each card (`createCard3D`), whose side faces show whenever a card is off-centre. */
  depth?: number;
  /** Drawn over the scene inside the Stage root (breadcrumbs, a fact card); it goes full screen with the view. */
  overlay?: ReactNode;
  /** Full screen, as `<Stage>`: controlled `fullscreen`, `defaultFullscreen`, `onFullscreenChange`, the button, labels. */
  fullscreen?: boolean;
  defaultFullscreen?: boolean;
  onFullscreenChange?: (fullscreen: boolean, meta: FullscreenChangeMeta) => void;
  fullscreenLabels?: Partial<FullscreenLabels>;
  fullscreenButton?: StageProps["fullscreenButton"];
  /** The Stage's handle: full screen from code or an agent. */
  ref?: Ref<StageHandle>;
  className?: string;
  style?: CSSProperties;
}

/**
 * Render a fancy-3d `Scene` on Babylon.js so it looks like the DOM renderer's
 * view of the same Scene: the core's palette, the core's unit scale
 * (`sceneToWorld`), and the core's framing (`frameScene`: level, front-on, at
 * the DOM `<Canvas fitOnMount>` zoom). Drag to orbit; the framing resets when
 * the scene's extent, the viewport or `yaw` changes. Mirrors fancy-3d-three's
 * `<SceneView>`.
 *
 * Babylon.js is left-handed: from the front-on camera (+z) world +x is on the
 * viewer's LEFT, so this component mirrors the core's x (which points right)
 * at its own boundary. Callers pass the same Scene they give the DOM renderer.
 */
export function SceneView({ className, style, children, overlay, fullscreen, defaultFullscreen, onFullscreenChange, fullscreenLabels, fullscreenButton, ref, ...props }: SceneViewProps) {
  return (
    <Stage
      clearColor="transparent"
      className={className}
      style={style}
      overlay={overlay}
      fullscreen={fullscreen}
      defaultFullscreen={defaultFullscreen}
      onFullscreenChange={onFullscreenChange}
      fullscreenLabels={fullscreenLabels}
      fullscreenButton={fullscreenButton}
      ref={ref}
    >
      <SceneViewContent {...props} />
      {children}
    </Stage>
  );
}

function useSceneTheme(theme: SceneTheme | "auto", el: Element): SceneTheme {
  const [resolved, setResolved] = useState<SceneTheme>(() => resolveSceneTheme(theme, el));
  useEffect(() => {
    const update = () => setResolved(resolveSceneTheme(theme, el));
    update();
    if (theme !== "auto" || typeof MutationObserver === "undefined") return;
    // Follow the page when it switches mode, as the DOM renderer's cards do.
    const mo = new MutationObserver(update);
    mo.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ["class", "data-theme"] });
    return () => mo.disconnect();
  }, [theme, el]);
  return resolved;
}

function disposeCard(mesh: Mesh) {
  const material = mesh.material;
  mesh.dispose(false, false);
  if (material instanceof MultiMaterial) material.dispose(false, true, true);
  else material?.dispose(false, true);
}

/**
 * One painted Scene node, placed for `<SceneView>`: face on the scene plane at
 * its (Babylon) placement, facing the front-on camera on +z.
 *
 * Flat by default, as the DOM draws a card. A card with thickness shows its
 * inner side face to the camera whenever it is off-centre: a lit 1px line
 * outside its border that the DOM card does not have. `depth > 0` extrudes it
 * with `createCard3D`, thickness behind the face.
 */
export function createSceneCard(opts: {
  scene: BJScene;
  node: SceneNode;
  at: WorldPlacement;
  theme: SceneTheme;
  depth: number;
  edgeColor: string;
}): Mesh {
  const { scene, node, at, theme, depth, edgeColor } = opts;
  const name = `scene-node-${node.id}`;
  const front = { type: "widget" as const, widget: node.widget, pixelWidth: at.pixelWidth, pixelHeight: at.pixelHeight, theme };
  let mesh: Mesh;
  if (depth > 0) {
    mesh = createCard3D({ scene, name, width: at.width, height: at.height, depth, theme, edge: { type: "color", color: edgeColor }, front });
  } else {
    mesh = createPanel({ scene, name, width: at.width, height: at.height, surface: front });
    // A Babylon plane faces -z; turn it to face the camera on +z.
    mesh.rotation.y = Math.PI;
  }
  mesh.position = new Vector3(at.x, at.y, at.z - depth / 2);
  mesh.metadata = { ...(mesh.metadata ?? {}), nodeId: node.id, kind: node.widget.kind };
  return mesh;
}

/** The core's placements in Babylon's left-handed world: x mirrored. */
export function toBabylonPlacements(placements: WorldPlacement[]): WorldPlacement[] {
  return placements.map((p) => ({ ...p, x: p.x === 0 ? 0 : -p.x }));
}

function SceneViewContent({
  scene,
  theme = "auto",
  background = "theme",
  yaw = 0,
  live,
  depth = 0,
  showGrid = false,
  gridSize = 20,
}: Omit<SceneViewProps, "className" | "style" | "children" | "overlay" | "fullscreen" | "defaultFullscreen" | "onFullscreenChange" | "fullscreenLabels" | "fullscreenButton" | "ref">) {
  const stage = useStage();
  const resolved = useSceneTheme(theme, stage.canvas);
  const palette = useMemo(() => scenePalette(resolved, stage.canvas), [resolved, stage.canvas]);
  const placements = useMemo(() => toBabylonPlacements(sceneToWorld(scene)), [scene]);
  const liveContent = new Map<string, ReactNode>();
  if (live) {
    for (const node of scene.nodes) {
      const content = live(node);
      if (content != null && content !== false) liveContent.set(node.id, content);
    }
  }

  // The surface: with a grid, the WebGL canvas clears transparent and the
  // Stage's own box carries the colour and the dots, as the DOM Canvas does.
  const surface = background === "theme" ? palette.canvas : background;
  useEffect(() => {
    const clear = showGrid ? "transparent" : surface;
    stage.scene.clearColor = clearColorOf(clear);
    const box = stage.canvas.parentElement;
    if (box) box.style.backgroundColor = showGrid && surface !== "transparent" ? surface : "";
  }, [stage, surface, showGrid]);

  // Frame the camera: level, front-on, at the DOM fit's scale. Keyed on the
  // scene's extent rather than its data, so editing a value does not throw
  // away the user's orbit.
  const extent = JSON.stringify(sceneBounds(scene));
  useEffect(() => {
    const { scene: bj, canvas, engine } = stage;
    const frame = () => {
      const cam = bj.activeCamera as ArcRotateCamera | null;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!cam || !width || !height) return;
      engine.resize();
      paintGrid(stage.canvas.parentElement, showGrid, scene, width, height, gridSize, palette.grid);
      const f = frameScene(scene, { width, height, fovY: cam.fov });
      // Babylon's ArcRotateCamera: alpha pi/2 is on +z. With x mirrored, a
      // growing alpha swings the camera to the viewer's right.
      cam.upperBetaLimit = Math.PI / 2;
      cam.lowerRadiusLimit = Math.min(cam.lowerRadiusLimit ?? f.distance, f.distance / 4);
      cam.upperRadiusLimit = Math.max(cam.upperRadiusLimit ?? f.distance, f.distance * 4);
      cam.target = new Vector3(...f.target);
      cam.alpha = Math.PI / 2 + yaw;
      cam.beta = f.beta;
      cam.radius = f.distance;
    };
    frame();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(frame);
    ro.observe(canvas);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, extent, yaw, showGrid, gridSize, palette.grid]);

  // Painted cards: rebuilt only when a painted node, the theme or the depth changes.
  const painted = scene.nodes.filter((n) => !liveContent.has(n.id));
  const paintedKey = JSON.stringify([painted, resolved, depth]);
  useEffect(() => {
    const meshes: Mesh[] = [];
    for (const node of painted) {
      const at = placements.find((p) => p.id === node.id);
      if (!at) continue;
      meshes.push(createSceneCard({ scene: stage.scene, node, at, theme: resolved, depth, edgeColor: palette.cardBorder }));
    }
    return () => meshes.forEach(disposeCard);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, paintedKey, placements]);

  return (
    <>
      {[...liveContent.entries()].map(([id, content]) => {
        const at = placements.find((p) => p.id === id);
        return at ? <LiveNode key={id} id={id} at={at} content={content} /> : null;
      })}
    </>
  );
}

function LiveNode({ id, at, content }: { id: string; at: WorldPlacement; content: ReactNode }) {
  const position = useMemo<[number, number, number]>(() => [at.x, at.y, at.z], [at.x, at.y, at.z]);
  return (
    // Turned to face the +z camera, so the overlay reads left-to-right.
    <Monitor
      name={id}
      position={position}
      rotationY={Math.PI}
      width={at.width}
      height={at.height}
      pixelWidth={at.pixelWidth}
      pixelHeight={at.pixelHeight}
      bezelThickness={0}
      background="transparent"
    >
      {content}
    </Monitor>
  );
}

/**
 * The DOM Canvas's dot grid on a Stage's box: same dot, spacing x zoom, and the
 * same offset `fitOnMount` pans to, from the core's `fitZoom`.
 */
function paintGrid(box: HTMLElement | null, on: boolean, scene: FancyScene, width: number, height: number, gridSize: number, color: string) {
  if (!box) return;
  const b = sceneBounds(scene);
  if (!on || !b) {
    box.style.backgroundImage = "";
    box.style.backgroundSize = "";
    box.style.backgroundPosition = "";
    return;
  }
  const zoom = fitZoom(b, width, height);
  const contentW = b.maxX - b.minX + FIT_PADDING * 2;
  const contentH = b.maxY - b.minY + FIT_PADDING * 2;
  const panX = (width - contentW * zoom) / 2 - b.minX * zoom + FIT_PADDING * zoom;
  const panY = (height - contentH * zoom) / 2 - b.minY * zoom + FIT_PADDING * zoom;
  box.style.backgroundImage = `radial-gradient(circle, ${color} 1px, transparent 1px)`;
  box.style.backgroundSize = `${gridSize * zoom}px ${gridSize * zoom}px`;
  box.style.backgroundPosition = `${panX}px ${panY}px`;
}
