// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Scene as BJScene } from "@babylonjs/core/scene";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial";
import type { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial";
import { PX_PER_UNIT, SCENE_PALETTES, sceneToWorld, type Scene } from "@particle-academy/fancy-3d";

const paintSpy = vi.hoisted(() => ({ fn: null as null | ReturnType<typeof vi.fn> }));
vi.mock("../src/painters", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/painters")>();
  paintSpy.fn = vi.fn(real.paintWidget);
  return { ...real, paintWidget: paintSpy.fn };
});

import { paintWidget } from "../src/painters";
import { createCard3D } from "../src/primitives";
import { clearColorOf, createSceneCard, overlayScale, toBabylonPlacements } from "../src/react";
import { Vector3 } from "@babylonjs/core/Maths/math.vector";

/**
 * The same Scene must look the same on Babylon.js as in the DOM renderer.
 * Before this, the adapter painted every card dark, squeezed each card face
 * into a fixed 256 x 256 atlas cell (skewed, crowded text), lit UI surfaces so
 * a white card read grey, and divided Monitor overlays by devicePixelRatio, so
 * on a HiDPI screen a live card shrank onto its neighbour.
 */

/** jsdom has no 2D canvas: record what a painter draws instead. */
function fakeContext() {
  const fills: string[] = [];
  const ctx: Record<string, unknown> = {
    fillStyle: "#000000", strokeStyle: "#000000", font: "", lineWidth: 1, textAlign: "left", textBaseline: "top", lineJoin: "miter", globalAlpha: 1,
    save() {}, restore() {}, scale() {}, translate() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {}, arcTo() {}, arc() {}, clip() {}, stroke() {},
    fill() { fills.push(String(ctx.fillStyle)); },
    fillRect() { fills.push(String(ctx.fillStyle)); },
    fillText() {}, clearRect() {}, drawImage() {},
    getImageData() { return { data: new Uint8ClampedArray(4) }; },
    measureText(t: string) { return { width: t.length * 7 }; },
    createLinearGradient() { return { addColorStop() {} }; },
  };
  return { ctx, fills };
}

const KPI = { kind: "kpi", label: "Revenue", value: "$48.2k", delta: "+12.4%", trend: "up" } as const;

let engine: NullEngine;
let scene: BJScene;
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function () {
    return fakeContext().ctx as unknown as CanvasRenderingContext2D;
  } as never);
  engine = new NullEngine();
  scene = new BJScene(engine);
});
afterEach(() => {
  scene.dispose();
  engine.dispose();
  vi.restoreAllMocks();
  document.documentElement.className = "";
});

describe("painted cards follow the scene theme", () => {
  it("paints a light card on a light page, as the DOM renderer does", () => {
    const { ctx, fills } = fakeContext();
    paintWidget(ctx as unknown as CanvasRenderingContext2D, KPI, 240, 150);
    expect(fills[0]).toBe(SCENE_PALETTES.light.card);
  });

  it("paints a dark card under a dark page", () => {
    document.documentElement.classList.add("dark");
    const { ctx, fills } = fakeContext();
    paintWidget(ctx as unknown as CanvasRenderingContext2D, KPI, 240, 150);
    expect(fills[0]).toBe(SCENE_PALETTES.dark.card);
  });
});

describe("createCard3D", () => {
  it("paints the front face at the card's own aspect, at the core's unit scale", () => {
    const mesh = createCard3D({ scene, width: 3, height: 2.2, depth: 0.01, front: { type: "widget", widget: KPI } });
    expect(mesh.material).toBeInstanceOf(MultiMaterial);
    const front = (mesh.material as MultiMaterial).subMaterials[0] as StandardMaterial;
    expect(front.emissiveTexture).toBeTruthy();
    // The widget is painted at world size x PX_PER_UNIT scene px (300 x 220),
    // its own aspect; the old atlas painted every face into a 256 x 256 cell.
    // (Asserted on the paint call, not the texture: NullEngine rounds texture
    // sizes to a power of two.)
    const call = paintSpy.fn!.mock.calls.findLast((c) => c[1] === KPI)!;
    expect([call[2], call[3]]).toEqual([Math.round(3 * PX_PER_UNIT), Math.round(2.2 * PX_PER_UNIT)]);
  });

  it("draws UI surfaces unlit, so a card shows its palette's exact colours", () => {
    const mesh = createCard3D({ scene, width: 2.4, height: 1.5, front: { type: "widget", widget: KPI } });
    const front = (mesh.material as MultiMaterial).subMaterials[0] as StandardMaterial;
    expect(front.disableLighting).toBe(true);
    // Unlit StandardMaterial ADDS emissiveColor to the emissive texture.
    expect(front.emissiveColor.toHexString()).toBe("#000000");
  });

  it("gives the sides the theme's edge colour, one material per face", () => {
    const mesh = createCard3D({ scene, width: 2.4, height: 1.5, front: { type: "widget", widget: KPI } });
    const subs = (mesh.material as MultiMaterial).subMaterials as StandardMaterial[];
    expect(subs).toHaveLength(6);
    expect(mesh.subMeshes).toHaveLength(6);
    expect(subs[1].diffuseColor.toHexString().toLowerCase()).toBe(SCENE_PALETTES.light.edge);
  });
});

describe("SceneView cards", () => {
  const at = { id: "owner", x: -3.3, y: -0.05, z: 0, width: 2.4, height: 1.5, pixelWidth: 240, pixelHeight: 150 };
  const node = { id: "owner", position: { x: 660, y: 40 }, size: { w: 240, h: 150 }, widget: KPI };

  it("paints a card FLAT by default, facing the front-on camera, as the DOM draws it", () => {
    // A card with thickness shows its inner side face to the camera when it is
    // off-centre: a lit 1px line outside its border that the DOM card lacks.
    const mesh = createSceneCard({ scene, node, at, theme: "light", depth: 0, edgeColor: "#e4e4e7" });
    expect(mesh.getTotalVertices()).toBe(4);
    expect(mesh.position.asArray()).toEqual([at.x, at.y, at.z]);
    // Its face normal points at the front-on camera on +z (a plane facing away
    // would be back-face culled and the card would vanish).
    mesh.computeWorldMatrix(true);
    const normals = mesh.getVerticesData("normal")!;
    const n = Vector3.TransformNormal(new Vector3(normals[0], normals[1], normals[2]), mesh.getWorldMatrix());
    expect(n.z).toBeGreaterThan(0.99);
  });

  it("extrudes only when a depth is asked for, its face still on the scene plane", () => {
    const mesh = createSceneCard({ scene, node, at, theme: "light", depth: 0.06, edgeColor: "#e4e4e7" });
    expect(mesh.getTotalVertices()).toBe(24);
    expect(mesh.position.z + 0.06 / 2).toBeCloseTo(at.z);
  });
});

describe("SceneView helpers", () => {
  it("mirrors the core's x into Babylon's left-handed world, and nothing else", () => {
    const scene2D: Scene = {
      nodes: [
        { id: "a", position: { x: 0, y: 0 }, widget: KPI },
        { id: "b", position: { x: 400, y: 0 }, widget: KPI },
      ],
      edges: [],
    };
    const core = sceneToWorld(scene2D);
    const bj = toBabylonPlacements(core);
    expect(bj.map((p) => p.x)).toEqual(core.map((p) => -p.x));
    expect(bj.map((p) => [p.y, p.z, p.width, p.height])).toEqual(core.map((p) => [p.y, p.z, p.width, p.height]));
  });

  it("maps Monitor corners by the buffer's own ratio, not devicePixelRatio", () => {
    const dpr = vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(1.5);
    // The engine does not adapt to the device ratio: buffer = CSS size.
    expect(overlayScale(1214, 440, 1214, 440)).toEqual([1, 1]);
    // A buffer at twice the CSS size maps back by half.
    expect(overlayScale(2428, 880, 1214, 440)).toEqual([0.5, 0.5]);
    dpr.mockRestore();
  });

  it("clears transparent on request, and honours a 6-digit hex", () => {
    expect(clearColorOf("transparent").a).toBe(0);
    const c = clearColorOf("#0d0a1a");
    expect([c.r, c.g, c.b, c.a].map((v) => Math.round(v * 255))).toEqual([13, 10, 26, 255]);
  });
});
