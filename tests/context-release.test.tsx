// @vitest-environment jsdom
// A Stage, a SceneView or the <Canvas> engine that unmounts must give its WebGL
// context back. Babylon's `engine.dispose()` only releases the context when the
// engine was created with `loseContextOnDispose: true`; without it the context
// lives until garbage collection, and Chrome keeps at most 16, so mounting and
// unmounting more views than that logs "Too many active WebGL contexts".
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no WebGL: the Stage runs on Babylon's NullEngine. The test engine
// models what a real one does with the option: dispose loses the context only
// when the engine was asked to.
const gl = vi.hoisted(() => ({ options: [] as Array<Record<string, unknown> | undefined>, live: 0 }));
vi.mock("@babylonjs/core/Engines/engine", async () => {
  const { NullEngine } = await import("@babylonjs/core/Engines/nullEngine");
  class TestEngine extends NullEngine {
    private el: HTMLCanvasElement;
    private loseOnDispose: boolean;
    constructor(canvas: HTMLCanvasElement, _antialias?: boolean, options?: Record<string, unknown>) {
      super();
      this.el = canvas;
      this.loseOnDispose = options?.loseContextOnDispose === true;
      gl.options.push(options);
      gl.live++;
    }
    override getRenderingCanvas() {
      return this.el;
    }
    override resize() {}
    override dispose() {
      super.dispose();
      if (this.loseOnDispose) gl.live--;
    }
  }
  return { Engine: TestEngine };
});

const { Stage, SceneView } = await import("../src/react");

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  gl.options = [];
  gl.live = 0;
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  container.remove();
  vi.unstubAllGlobals();
});

describe("WebGL context release", () => {
  it("a Stage releases its context on unmount", () => {
    act(() => root.render(<Stage style={{ width: 320, height: 200 }} />));
    expect(gl.live).toBe(1);
    act(() => root.unmount());
    expect(gl.live).toBe(0);
  });

  it("mounting and unmounting 20 views leaves no context alive (Chrome keeps 16)", () => {
    for (let i = 0; i < 20; i++) {
      const r = createRoot(container);
      act(() => r.render(i % 2 ? <Stage /> : <SceneView scene={{ nodes: [], edges: [] }} />));
      act(() => r.unmount());
    }
    expect(gl.options).toHaveLength(20);
    expect(gl.live).toBe(0);
  });

  // The <Canvas> engine (src/engine.ts) loads Babylon with a lazy `require`
  // that vitest cannot intercept, and a real Engine needs WebGL, which jsdom
  // lacks. It is covered by the headless browser check instead.
});
