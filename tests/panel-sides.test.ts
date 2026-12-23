import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine";
import { Mesh } from "@babylonjs/core/Meshes/mesh";
import { Scene } from "@babylonjs/core/scene";
import { createPanel, createSign } from "../src/primitives";

const surface = { type: "color", color: "#ffffff" } as const;
let engine: NullEngine;
let scene: Scene;
beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
});
afterEach(() => {
  scene.dispose();
  engine.dispose();
});

/**
 * How the picture runs for someone looking at the side that faces `z`:
 * "readable", "mirrored", or "missing" when no face points that way.
 * Babylon is left-handed: from -Z, right is +X; from +Z, right is -X.
 */
function side(mesh: Mesh, z: 1 | -1): string {
  const at = mesh.getVerticesData("position")!;
  const normals = mesh.getVerticesData("normal")!;
  const uvs = mesh.getVerticesData("uv")!;
  const corners = [...Array(mesh.getTotalVertices()).keys()].filter((i) => Math.sign(Math.round(normals[i * 3 + 2])) === z);
  if (corners.length === 0) return "missing";
  const right = corners.filter((i) => at[i * 3] * -z > 0);
  return right.every((i) => uvs[i * 2] === 1) ? "readable" : "mirrored";
}

describe("panel sides", () => {
  it("shows a sign from both sides, and the text reads the right way round on each", () => {
    const { panel } = createSign({ scene, width: 2, height: 1, surface });
    expect(side(panel, 1)).toBe("readable"); // where <Stage>'s default camera is
    expect(side(panel, -1)).toBe("readable");
  });

  it("does not mirror the back of a double-sided panel", () => {
    const panel = createPanel({ scene, width: 2, height: 1, surface, sideOrientation: Mesh.DOUBLESIDE });
    expect(side(panel, 1)).toBe("readable");
    expect(side(panel, -1)).toBe("readable");
  });

  it("leaves a plain panel one-sided, facing -Z", () => {
    const panel = createPanel({ scene, width: 2, height: 1, surface });
    expect(side(panel, 1)).toBe("missing");
    expect(side(panel, -1)).toBe("readable");
  });
});
