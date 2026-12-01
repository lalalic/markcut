import { describe, expect, it, vi } from "vitest";
import { compileDescriptiveRoot, parseImportsBlock, extractDependencySpecs } from "./compiler";
describe("parseImportsBlock", () => {
  it("parses named re-exports: export { Name } from \"spec\"", () => {
    const entries = parseImportsBlock(`export { PieChart } from "npm:recharts"`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "PieChart", from: "npm:recharts", exports: "PieChart" });
  });

  it("parses multiple named re-exports from same source", () => {
    const entries = parseImportsBlock(`export { BarChart, LineChart } from "npm:recharts"`);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toEqual({ name: "BarChart", from: "npm:recharts", exports: "BarChart" });
    expect(entries[1]).toEqual({ name: "LineChart", from: "npm:recharts", exports: "LineChart" });
  });

  it("parses aliased re-exports: export { Name as Alias } from \"spec\"", () => {
    const entries = parseImportsBlock(`export { PieChart as MyPie } from "npm:recharts"`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "MyPie", from: "npm:recharts", exports: "PieChart" });
  });

  it("parses inline function definitions: export function Name(...) { ... }", () => {
    const entries = parseImportsBlock(`export function Hello({ name }) {\n  return <div>Hello {name}</div>;\n}`);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("Hello");
    expect(entries[0].from).toBeUndefined();
  });

  it("parses default export function: export default function Name(...) { ... }", () => {
    const entries = parseImportsBlock(`export default function Greeting({ text }) {\n  return <h1>{text}</h1>;\n}`);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("Greeting");
  });

  it("handles mixed block with re-exports and inline functions", () => {
    const entries = parseImportsBlock(`export { PieChart } from "npm:recharts"
export { StatCounter } from "npm:stat-counter"
export function Hello() {
  return <div>Hello</div>;
}`);
    expect(entries).toHaveLength(3);
    expect(entries[0]).toEqual({ name: "PieChart", from: "npm:recharts", exports: "PieChart" });
    expect(entries[1]).toEqual({ name: "StatCounter", from: "npm:stat-counter", exports: "StatCounter" });
    expect(entries[2].name).toBe("Hello");
  });

  it("returns empty array for empty input", () => {
    expect(parseImportsBlock("")).toEqual([]);
  });

  it("parses import statements (internal) and export declarations (registered)", () => {
    const entries = parseImportsBlock(`import { something } from "other"
// comment
export { PieChart } from "npm:recharts"
`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "PieChart", from: "npm:recharts", exports: "PieChart" });
  });

  it("tracks import scope for bare export { Name } re-exports", () => {
    const entries = parseImportsBlock(`import { PieChart as MyPie } from "npm:recharts"
export { MyPie }`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "MyPie", from: "npm:recharts", exports: "PieChart" });
  });

  it("import statements are internal deps, not component registrations", () => {
    const entries = parseImportsBlock(`import Recharts from "npm:recharts"`);
    expect(entries).toHaveLength(0);
  });

  it("parses export default Name from \"spec\"", () => {
    const entries = parseImportsBlock(`export default Recharts from "npm:recharts"`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "Recharts", from: "npm:recharts", exports: "default" });
  });

  it("parses real-world JS imports block (exports only)", () => {
    const block = `import { PieChart } from "npm:recharts"
import { BarChart, LineChart } from "npm:recharts"
import { StatCounter as Counter } from "npm:stat-counter"

export { PieChart }
export { BarChart, LineChart }
export { Counter }

export function Hello({ name }) {
  return <div>Hello {name}</div>
}`;
    const entries = parseImportsBlock(block);
    // 4 re-exports (PieChart, BarChart, LineChart, Counter resolved from imports) + 1 inline function
    expect(entries).toHaveLength(5);
    expect(entries[0]).toEqual({ name: "PieChart", from: "npm:recharts", exports: "PieChart" });
    expect(entries[1]).toEqual({ name: "BarChart", from: "npm:recharts", exports: "BarChart" });
    expect(entries[2]).toEqual({ name: "LineChart", from: "npm:recharts", exports: "LineChart" });
    expect(entries[3]).toEqual({ name: "Counter", from: "npm:stat-counter", exports: "StatCounter" });
    expect(entries[4].name).toBe("Hello");
  });

  it("resolves components from importsBlock", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      importsBlock: `export { PieChart } from "npm:recharts"`,
      children: [{ type: "component", jsx: "<PieChart />", duration: 1 }],
    });
    const c = compiled.children[0] as any;
    expect(c.imports).toBeUndefined();
  });
});

describe("compileDescriptiveRoot — component imports", () => {
  // Components resolve imports through the global root.imports → ComposeContext
  // path, not through per-node imports.
  
  it("component nodes do not carry per-node imports", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      importsBlock: `export { PieChart } from "npm:recharts"
export { BarChart } from "npm:recharts"`,
      children: [
        { type: "component", jsx: "<PieChart />", duration: 1 },
        { type: "component", jsx: "<BarChart />", duration: 1 },
      ],
    });
    const c1 = compiled.children[0] as any;
    const c2 = compiled.children[1] as any;
    // Per-node imports field is undefined — components resolve at root level
    expect(c1.imports).toBeUndefined();
    expect(c2.imports).toBeUndefined();
  });
});

describe("compileDescriptiveRoot", () => {
  it("compiles simple series into flat start/end timing", () => {
    const compiled = compileDescriptiveRoot({
      width: 640,
      height: 480,
      fps: 30,
      layout: "series",
      children: [
        { id: "img1", type: "image", src: "a.jpg", duration: 2 },
        { id: "v1", type: "video", src: "a.mp4", startFrom: 1, endAt: 4 },
      ],
    });

    expect(compiled.type).toBe("root");
    expect(compiled.isSeries).toBe(true);
    expect(compiled.children).toHaveLength(2);

    const first = compiled.children[0] as any;
    expect(first.start).toBe(0);
    expect(first.end).toBe(2);

    const second = compiled.children[1] as any;
    expect(second.startFrom).toBe(1);
    expect(second.endAt).toBe(4);
    expect(second.end).toBe(3);
  });

  it("allows explicit start in parallel root", () => {
    const compiled = compileDescriptiveRoot({
      layout: "parallel",
      children: [
        { id: "a", type: "image", src: "a.jpg", duration: 2, start: 1 },
        { id: "b", type: "image", src: "b.jpg", duration: 1, start: 0 },
      ],
    });

    expect(compiled.isSeries).toBe(false);
    expect(compiled.durationInSeconds).toBe(3);
    const first = compiled.children[0] as any;
    expect(first.start).toBe(1);
    expect(first.end).toBe(3);
  });

  it("warns on duplicate ids", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    compileDescriptiveRoot({
      children: [
        { id: "dup", type: "image", src: "a.jpg", duration: 2 },
        { id: "dup", type: "image", src: "b.jpg", duration: 2 },
      ],
    });
    expect(spy).toHaveBeenCalledWith(expect.stringMatching(/duplicate id/));
    spy.mockRestore();
  });

  it("compiles nested containers with correct aggregated duration", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "block-1",
          type: "parallel",
          children: [
            { id: "p-1", type: "image", src: "a.jpg", duration: 3, start: 0 },
            { id: "p-2", type: "image", src: "b.jpg", duration: 2, start: 1 },
          ],
        },
        {
          id: "block-2",
          type: "transitionSeries",
          transition: "fade",
          transitionTime: 0.5,
          children: [
            { id: "t-1", type: "component", jsx: "AnimatedHeadline", duration: 2 },
            { id: "t-2", type: "image", src: "c.jpg", duration: 2 },
          ],
        },
      ],
    });

    expect(compiled.children).toHaveLength(2);
    expect(compiled.durationInSeconds).toBeCloseTo(6.5);

    const first = compiled.children[0] as any;
    expect(first.type).toBe("folder");
    expect(first.isSeries).toBe(false);

    const second = compiled.children[1] as any;
    expect(second.type).toBe("folder");
    expect(second.isSeries).toBe(true);
    expect(second.transition).toBe("fade");
  });

  it("compiles scene as descriptive nested container", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "scene-1",
          type: "scene",
          children: [
            { id: "s1-img", type: "image", src: "hero.jpg", duration: 2 },
            { id: "s1-audio", type: "audio", src: "narration.mp3", duration: 1.5 },
          ],
        },
      ],
    });

    const scene = compiled.children[0] as any;
    expect(scene.type).toBe("scene");
    expect(scene.children).toHaveLength(2);
    expect(scene.durationInSeconds).toBe(2);
  });

  it("compiles include with src and include fallback children", () => {
    const withSrc = compileDescriptiveRoot({
      layout: "series",
      children: [{ id: "inc-src", type: "include", src: "./child.json", duration: 4 }],
    });

    const includeWithSrc = withSrc.children[0] as any;
    expect(includeWithSrc.type).toBe("include");
    expect(includeWithSrc.start).toBe(0);
    expect(includeWithSrc.end).toBe(4);

    const withChildren = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "inc-inline",
          type: "include",
          children: [
            { id: "inc-i1", type: "image", src: "a.jpg", duration: 3 },
            { id: "inc-i2", type: "image", src: "b.jpg", duration: 1, start: 1 },
          ],
        },
      ],
    });

    const includeInline = withChildren.children[0] as any;
    expect(includeInline.type).toBe("include");
    expect(includeInline.children).toHaveLength(2);
    expect(includeInline.end).toBe(3);
  });

  it("covers remaining types: effect (via effects:[]) and map", () => {
    const compiled = compileDescriptiveRoot({
      layout: "parallel",
      children: [
        {
          id: "fx-img",
          type: "image",
          src: "fx.jpg",
          duration: 2,
          effects: ["fadeIn"],
        },
        {
          id: "map-1",
          type: "map",
          duration: 4,
          waypoints: [
            { lat: 37.7749, lng: -122.4194, label: "SF" },
            { lat: 34.0522, lng: -118.2437, label: "LA" },
          ],
          routeMarker: "🚲",
          travelMode: "BICYCLING",
        },
      ],
    });

    // effects:[] on image compiles into Effect wrapper stream
    const effect = compiled.children[0] as any;
    expect(effect.type).toBe("effect");
    expect(effect.start).toBe(0);
    expect(effect.end).toBe(2);
    expect(effect.children).toHaveLength(1);

    const map = compiled.children.find((c: any) => c.id === "map-1") as any;
    expect(map.type).toBe("map");
    expect(map.end).toBe(4);
    expect(map.waypoints).toHaveLength(2);
    expect(map.routeMarker).toBe("🚲");
    expect(map.travelMode).toBe("BICYCLING");
  });

  it("compiles leaf node with effects=[fadeIn] (string shorthand)", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "img-fx",
          type: "image",
          src: "hero.jpg",
          duration: 3,
          effects: ["fadeIn"],
        },
      ],
    });

    // The leaf should be wrapped in an effect stream
    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("fadeIn");
    expect(fx.animationIterationCount).toBe(1);
    expect(fx.children).toHaveLength(1);
    expect(fx.children[0].type).toBe("image");
    expect(fx.children[0].src).toBe("hero.jpg");
    // Effect action spans leaf duration
    expect(fx.start).toBe(0);
    expect(fx.end).toBe(3);
    // Inner leaf action is relative (start=0)
    expect(fx.children[0].start).toBe(0);
    expect(fx.children[0].end).toBe(3);
  });

  it("compiles leaf node with effects as object specs", () => {
    const compiled = compileDescriptiveRoot({
      layout: "parallel",
      children: [
        {
          id: "img-fx-obj",
          type: "image",
          src: "card.jpg",
          duration: 2,
          start: 1,
          effects: [{
            animation: "bounceIn",
            animationTimingFunction: "ease-out",
            animationIterationCount: 2,
          }],
        },
      ],
    });

    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("bounceIn");
    expect(fx.animationTimingFunction).toBe("ease-out");
    expect(fx.animationIterationCount).toBe(2);
    // Outermost effect carries the absolute timing from parallel layout
    expect(fx.start).toBe(1);
    expect(fx.end).toBe(3);
    // Inner leaf timing is relative
    expect(fx.children[0].start).toBe(0);
    expect(fx.children[0].end).toBe(2);
  });

  it("compiles effects on container (parallel) nodes", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "container-fx",
          type: "parallel",
          effects: ["fadeIn"],
          children: [
            { id: "c1", type: "image", src: "a.jpg", duration: 2 },
            { id: "c2", type: "image", src: "b.jpg", duration: 3 },
          ],
        },
      ],
    });

    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("fadeIn");
    expect(fx.children).toHaveLength(1);
    const innerFolder = fx.children[0];
    expect(innerFolder.type).toBe("folder");
    expect(innerFolder.isSeries).toBe(false);
    expect(innerFolder.children).toHaveLength(2);
  });

  it("compiles multiple effects nested", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "multi-fx",
          type: "image",
          src: "multi.jpg",
          duration: 3,
          effects: ["fadeIn", "bounceIn"],
        },
      ],
    });

    const outer = compiled.children[0] as any;
    expect(outer.type).toBe("effect");
    expect(outer.animation).toBe("fadeIn"); // outermost = first in array
    expect(outer.children).toHaveLength(1);
    const inner = outer.children[0];
    expect(inner.type).toBe("effect");
    expect(inner.animation).toBe("bounceIn");
    expect(inner.children).toHaveLength(1);
    expect(inner.children[0].type).toBe("image");
  });

  it("compiles effects:[] on image into Effect wrapper stream", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "inner",
          type: "image",
          src: "inner.jpg",
          duration: 2,
          effects: ["fadeIn"],
        },
      ],
    });

    // effects:[fadeIn] on image compiles into Effect wrapper
    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("fadeIn");
    expect(fx.children).toHaveLength(1);
    expect(fx.children[0].type).toBe("image");
  });

  it("compiles effect with named params including duration", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "named-fx",
          type: "image",
          src: "hero.jpg",
          duration: 5,
          effects: ["fadeIn(2, ease-out, 3)"],
        },
      ],
    });

    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("fadeIn");
    expect(fx.animationTimingFunction).toBe("ease-out");
    expect(fx.animationIterationCount).toBe(3);
    // Effect duration from param overrides to 2s
    expect(fx.end - fx.start).toBe(2);
    // Inner leaf still plays full 5s
    expect(fx.children[0].end - fx.children[0].start).toBe(5);
  });

  it("compiles effect with comma-separated positional params (duration, timingFunction, iterationCount)", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "csv-fx",
          type: "image",
          src: "card.jpg",
          duration: 4,
          effects: ["fadeIn(2, ease-in, 3)"],
        },
      ],
    });

    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("fadeIn");
    expect(fx.animationTimingFunction).toBe("ease-in");
    expect(fx.animationIterationCount).toBe(3);
    expect(fx.end - fx.start).toBe(2);
  });

  it("compiles effect with positional params — duration only", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "dur-only",
          type: "image",
          src: "bg.jpg",
          duration: 4,
          effects: ["fadeIn(1.5)"],
        },
      ],
    });

    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("fadeIn");
    expect(fx.end - fx.start).toBe(1.5);
  });

  it("compiles effect with partial positional params — duration + timingFunction", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "partial-fx",
          type: "image",
          src: "card.jpg",
          duration: 4,
          effects: ["fadeIn(2.5, ease-out)"],
        },
      ],
    });

    const fx = compiled.children[0] as any;
    expect(fx.animation).toBe("fadeIn");
    expect(fx.animationTimingFunction).toBe("ease-out");
    expect(fx.animationIterationCount).toBe(1);
    expect(fx.end - fx.start).toBe(2.5);
  });

  it("supports deep nested layout containers across all modes", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "outer-series",
          type: "series",
          children: [
            {
              id: "inner-parallel",
              type: "parallel",
              children: [
                { id: "p1", type: "image", src: "1.jpg", duration: 2, start: 0 },
                { id: "p2", type: "image", src: "2.jpg", duration: 1.5, start: 0.5 },
              ],
            },
            {
              id: "inner-transition",
              type: "transitionSeries",
              transition: "fade",
              transitionTime: 0.25,
              children: [
                { id: "t1", type: "component", jsx: "AnimatedHeadline", duration: 2 },
                { id: "t2", type: "image", src: "3.jpg", duration: 1 },
              ],
            },
          ],
        },
      ],
    });

    // inner parallel = max(2, 0.5 + 1.5) = 2
    // inner transition = 2 + 1 - 0.25 = 2.75
    // outer series = 2 + 2.75 = 4.75
    expect(compiled.durationInSeconds).toBeCloseTo(4.75);

    const outer = compiled.children[0] as any;
    expect(outer.type).toBe("folder");
    expect(outer.isSeries).toBe(true);
    expect(outer.children).toHaveLength(2);

    const innerParallel = outer.children[0];
    expect(innerParallel.type).toBe("folder");
    expect(innerParallel.isSeries).toBe(false);

    const innerTransition = outer.children[1];
    expect(innerTransition.type).toBe("folder");
    expect(innerTransition.isSeries).toBe(true);
    expect(innerTransition.transition).toBe("fade");
  });

  it("supports merged transition syntax: transition:'wipe(0.8)' (inline time)", () => {
    const compiled = compileDescriptiveRoot({
      layout: "parallel",
      children: [
        {
          id: "ts",
          type: "transitionSeries",
          transition: "wipe(0.8)",
          children: [
            { id: "a1", type: "image", src: "a.jpg", duration: 2 },
            { id: "a2", type: "image", src: "b.jpg", duration: 2 },
          ],
        },
      ],
    });

    // ts local duration = 2 + 2 - 0.8 = 3.2
    expect(compiled.durationInSeconds).toBeCloseTo(3.2);

    const ts = compiled.children.find((c: any) => c.id === "ts") as any;
    expect(ts.transition).toBe("wipe");
    expect(ts.transitionTime).toBe(0.8);
    expect(ts.durationInSeconds).toBeCloseTo(3.2);
  });

  it("supports merged transition syntax inline time + separate transitionTime (separate wins)", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "ts",
          type: "transitionSeries",
          transition: "fade(0.5)",
          transitionTime: 0.9,
          children: [
            { id: "a1", type: "image", src: "a.jpg", duration: 2 },
            { id: "a2", type: "image", src: "b.jpg", duration: 2 },
          ],
        },
      ],
    });

    // separate transitionTime (0.9) overrides inline (0.5)
    // ts local duration = 2 + 2 - 0.9 = 3.1
    expect(compiled.durationInSeconds).toBeCloseTo(3.1);

    const ts = compiled.children.find((c: any) => c.id === "ts") as any;
    expect(ts.transition).toBe("fade");
    expect(ts.transitionTime).toBe(0.9);
  });

  it("supports transitionSeries nested inside parallel", () => {
    const compiled = compileDescriptiveRoot({
      layout: "parallel",
      children: [
        {
          id: "ts",
          type: "transitionSeries",
          transition: "wipe",
          transitionTime: 0.5,
          children: [
            { id: "a1", type: "image", src: "a.jpg", duration: 2 },
            { id: "a2", type: "image", src: "b.jpg", duration: 2 },
          ],
        },
        {
          id: "plain",
          type: "series",
          children: [{ id: "s1", type: "image", src: "c.jpg", duration: 2 }],
        },
      ],
    });

    // ts local duration = 2 + 2 - 0.5 = 3.5
    // plain local duration = 2
    // parallel root takes max => 3.5
    expect(compiled.durationInSeconds).toBeCloseTo(3.5);

    const ts = compiled.children.find((c: any) => c.id === "ts") as any;
    expect(ts.type).toBe("folder");
    expect(ts.transition).toBe("wipe");
    expect(ts.durationInSeconds).toBeCloseTo(3.5);
  });

  it("lets scene organize storyboard flow with series layout", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "scene-story",
          type: "scene",
          layout: "series",
          children: [
            { id: "shot-1", type: "image", src: "shot1.jpg", duration: 2 },
            { id: "shot-2", type: "image", src: "shot2.jpg", duration: 1 },
          ],
        },
      ],
    });

    const scene = compiled.children[0] as any;
    expect(scene.type).toBe("scene");
    expect(scene.durationInSeconds).toBe(3);

    // Scene layout is lowered into an inner legacy folder for runtime compatibility.
    expect(scene.children).toHaveLength(1);
    const sceneLayoutFolder = scene.children[0];
    expect(sceneLayoutFolder.type).toBe("folder");
    expect(sceneLayoutFolder.isSeries).toBe(true);
    expect(sceneLayoutFolder.children).toHaveLength(2);
  });

  it("distributes rhythm children across beats", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "beat-drop",
          type: "rhythm",
          src: "beat.mp3",
          spots: [0.5, 1.5, 2.5, 3.5],
          children: [
            { id: "b1", type: "image", src: "a.jpg" },
            { id: "b2", type: "image", src: "b.jpg" },
            { id: "b3", type: "image", src: "c.jpg" },
            { id: "b4", type: "image", src: "d.jpg" },
          ],
        },
      ],
    });

    const rhythm = compiled.children[0] as any;
    expect(rhythm.type).toBe("rhythm");
    expect(rhythm.children).toHaveLength(4);

    // child[0] starts at beat 0.5, ends at beat 1.5 => duration 1
    expect(rhythm.children[0].start).toBe(0.5);
    expect(rhythm.children[0].end).toBe(1.5);

    // child[1] starts at beat 1.5, ends at beat 2.5 => duration 1
    expect(rhythm.children[1].start).toBe(1.5);
    expect(rhythm.children[1].end).toBe(2.5);

    // last child starts at last beat (3.5), extends by avg gap (1.0) => ends at 4.5
    expect(rhythm.children[3].end).toBe(4.5);
    // rhythm duration = last spot + avg gap
    expect(rhythm.durationInSeconds).toBe(4.5);
  });

  it("lets scene organize storyboard flow with transitionSeries layout", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "scene-trans",
          type: "scene",
          layout: "transitionSeries",
          transition: "fade",
          transitionTime: 0.5,
          children: [
            { id: "a", type: "image", src: "a.jpg", duration: 2 },
            { id: "b", type: "image", src: "b.jpg", duration: 2 },
          ],
        },
      ],
    });

    const scene = compiled.children[0] as any;
    expect(scene.durationInSeconds).toBeCloseTo(3.5);
    const sceneLayoutFolder = scene.children[0];
    expect(sceneLayoutFolder.type).toBe("folder");
    expect(sceneLayoutFolder.transition).toBe("fade");
    expect(sceneLayoutFolder.durationInSeconds).toBeCloseTo(3.5);
  });

  it("compiles audio node with volume and foreground", () => {
    const compiled = compileDescriptiveRoot({
      layout: "parallel",
      children: [
        { id: "bgm", type: "audio", src: "bg.mp3", duration: 5, volume: 0.3, foreground: false },
        { id: "sfx", type: "audio", src: "sfx.wav", duration: 1, volume: 1, start: 2 },
        { id: "tts", type: "audio", src: "tts.mp3", duration: 1, isNarration: true },
      ],
    });

    const bgm = compiled.children.find((c: any) => c.id === "bgm") as any;
    expect(bgm.type).toBe("audio");
    expect(bgm.volume).toBe(0.3);
    expect(bgm.foreground).toBe(false);
    expect(bgm.end).toBe(5);

    const sfx = compiled.children.find((c: any) => c.id === "sfx") as any;
    expect(sfx.start).toBe(2);
    expect(sfx.end).toBe(3);
    const tts=compiled.children.find((c:any)=>c.id==='tts') as any;
    expect(tts.isNarration).toBe(true);
  });

  it("compiles component node with props", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "headline",
          type: "component",
          jsx: "<AnimatedHeadline text='Hello' gradient />",
          duration: 3,
        },
      ],
    });

    const c = compiled.children[0] as any;
    expect(c.type).toBe("component");
    expect(c.jsx).toContain("AnimatedHeadline");
    expect(c.end).toBe(3);
  });

  it("compiles rhythm without children as audio leaf", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        { id: "beat", type: "rhythm", src: "beat.mp3", spots: [0.5, 2.5] },
      ],
    });

    const r = compiled.children[0] as any;
    expect(r.type).toBe("rhythm");
    expect(r.src).toBe("beat.mp3");
    expect(r.children).toEqual([]);
    // rhythm duration = last spot + avg gap = 2.5 + 2.0 = 4.5
    expect(r.end).toBeCloseTo(4.5);
  });

  it("compiles include with src as leaf", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        { id: "inc", type: "include", src: "./child.json", duration: 3 },
      ],
    });

    const inc = compiled.children[0] as any;
    expect(inc.type).toBe("include");
    expect(inc.src).toBe("./child.json");
    expect(inc.end).toBe(3);
  });

  it("compiles effects:[] with named params (duration, timingFunction, iterationCount)", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "inner",
          type: "image",
          src: "inner.jpg",
          duration: 2,
          effects: [{ animation: "fadeIn", duration: 3 }],
        },
      ],
    });

    const fx = compiled.children[0] as any;
    expect(fx.type).toBe("effect");
    expect(fx.animation).toBe("fadeIn");
    expect(fx.children).toHaveLength(1);
    expect(fx.children[0].type).toBe("image");
  });

  it("uses defaults when duration is missing", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        { id: "no-dr", type: "image", src: "x.jpg" },
        { id: "no-dr-vid", type: "video", src: "x.mp4" },
      ],
    });

    const img = compiled.children[0] as any;
    expect(img.end).toBe(3); // image default is 3s

    const vid = compiled.children[1] as any;
    expect(vid.end).toBe(3); // video default is 3s
  });

  it("uses default duration when duration is missing", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        { id: "no-dr", type: "image", src: "x.jpg" },
      ],
    });
    const img = compiled.children[0] as any;
    expect(img.end).toBe(3); // image default is 3s
  });

  it("preserves root-level instruction and stylesheet", () => {
    const compiled = compileDescriptiveRoot({
      instruction: "A stylish promo",
      stylesheet: "body { font-family: sans-serif; }",
      children: [
        { id: "a", type: "image", src: "a.jpg", duration: 2 },
      ],
    });

    expect((compiled as any).instruction).toBe("A stylish promo");
    expect(compiled.stylesheet).toBe("body { font-family: sans-serif; }");
  });

  it("compiles map with waypoints", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        {
          id: "route",
          type: "map",
          duration: 5,
          waypoints: [
            { lat: 48.8566, lng: 2.3522, label: "Paris" },
            { lat: 51.5074, lng: -0.1278, label: "London" },
          ],
          travelMode: "DRIVING",
        },
      ],
    });

    const m = compiled.children[0] as any;
    expect(m.type).toBe("map");
    expect(m.waypoints).toHaveLength(2);
    expect(m.travelMode).toBe("DRIVING");
    expect(m.end).toBe(5);
  });

  it("filters invisible children", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [
        { id: "visible", type: "image", src: "a.jpg", duration: 2 },
        { id: "hidden", type: "image", src: "b.jpg", duration: 2, visible: false },
      ],
    });

    expect(compiled.children).toHaveLength(1);
    const firstVisible = compiled.children[0] as any;
    expect(firstVisible.id).toBe("visible");
  });

  it("compiles empty children array", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      children: [],
    });

    expect(compiled.children).toHaveLength(0);
    expect(compiled.durationInSeconds).toBe(0);
  });

  it("does not synthesize event ids for nodes without explicit id", () => {
    const compiled = compileDescriptiveRoot({
      children: [
        { type: "image", src: "a.jpg", duration: 1 },
        { type: "image", src: "b.jpg", duration: 1 },
      ],
    });

    const [a, b] = compiled.children as any[];
    expect(a.id).toBeUndefined();
    expect(b.id).toBeUndefined();
  });
});

describe("extractDependencySpecs", () => {
  it("extracts from export { Name } from \"spec\"", () => {
    expect(extractDependencySpecs(`export { PieChart } from "npm:recharts"`)).toEqual(["npm:recharts"]);
  });

  it("extracts from import statements", () => {
    expect(extractDependencySpecs(`import { useState } from "react"`)).toEqual(["react"]);
  });

  it("extracts multiple specs from mixed block", () => {
    const block = `import { useState } from "react"
import ReactMarkdown from 'npm:react-markdown'
export { PieChart } from "npm:recharts"`;
    expect(extractDependencySpecs(block)).toEqual(["react", "npm:react-markdown", "npm:recharts"]);
  });

  it("extracts from export default Name from \"spec\"", () => {
    expect(extractDependencySpecs(`export default Recharts from "npm:recharts"`)).toEqual(["npm:recharts"]);
  });

  it("returns empty array for block with no from clauses", () => {
    expect(extractDependencySpecs(`export function Hello() { return null; }`)).toEqual([]);
  });

  it("extracts bare package names without npm: prefix", () => {
    expect(extractDependencySpecs(`import { something } from "lodash"`)).toEqual(["lodash"]);
  });

  it("handles semicolons after from spec", () => {
    expect(extractDependencySpecs(`import { x } from "react";`)).toEqual(["react"]);
    expect(extractDependencySpecs(`export { X } from "npm:recharts";`)).toEqual(["npm:recharts"]);
  });

  it("handles single and double quotes", () => {
    expect(extractDependencySpecs(`import { x } from 'react'`)).toEqual(["react"]);
    expect(extractDependencySpecs(`import { x } from \`react\``)).toEqual(["react"]);
  });

  it("handles spec with hash subpath", () => {
    expect(extractDependencySpecs(`export { Comp } from "npm:recharts#es/BarChart"`)).toEqual(["npm:recharts#es/BarChart"]);
  });
});

describe("parseImportsBlock edge cases", () => {
  it("parses export { default } from \"spec\"", () => {
    const entries = parseImportsBlock(`export { default } from "npm:recharts"`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "default", from: "npm:recharts", exports: "default" });
  });

  it("parses export { default as Name } from \"spec\"", () => {
    const entries = parseImportsBlock(`export { default as PieChart } from "npm:recharts"`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "PieChart", from: "npm:recharts", exports: "default" });
  });

  it("import-only block produces no entries (internal deps only)", () => {
    const entries = parseImportsBlock(`import { useState } from "react"
import ReactMarkdown from 'npm:react-markdown'`);
    expect(entries).toHaveLength(0);
  });

  it("bare export without matching import produces no entry", () => {
    const entries = parseImportsBlock(`export { Unknown }`);
    expect(entries).toHaveLength(0);
  });

  it("comment lines are skipped", () => {
    const entries = parseImportsBlock(`// comment
export { PieChart } from "npm:recharts"
/* block comment */
export function Hello() { return null; }`);
    expect(entries).toHaveLength(2);
    expect(entries[0].name).toBe("PieChart");
    expect(entries[1].name).toBe("Hello");
  });

  it("handles multiline inline function with nested braces", () => {
    const entries = parseImportsBlock(`export function Card({ title, children }) {
  return <div style={{ padding: 10, margin: 5 }}>
    <h2>{title}</h2>
    {children}
  </div>;
}`);
    expect(entries).toHaveLength(1);
    expect(entries[0].name).toBe("Card");
    expect(entries[0].from).toBeUndefined();
  });

  it("handles default import with as alias followed by bare re-export", () => {
    const entries = parseImportsBlock(`import ReactMarkdown from 'npm:react-markdown'
export { ReactMarkdown }`);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toEqual({ name: "ReactMarkdown", from: "npm:react-markdown", exports: "default" });
  });
});

describe("compileDescriptiveRoot with importsBlock", () => {
  it("compiles component with re-exported import", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      importsBlock: `export { PieChart } from "npm:recharts"`,
      children: [
        { type: "component", jsx: "<PieChart />", duration: 2 },
      ],
    });
    expect(compiled.children).toHaveLength(1);
    const c = compiled.children[0] as any;
    expect(c.type).toBe("component");
    expect(c.jsx).toBe("<PieChart />");
  });

  it("compiles component with inline function definition from importsBlock", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      importsBlock: `export function Greeting({ name }) {
  return <div>Hello {name}</div>;
}`,
      children: [
        { type: "component", jsx: "<Greeting name='World' />", duration: 3 },
      ],
    });
    expect(compiled.children).toHaveLength(1);
    const c = compiled.children[0] as any;
    expect(c.type).toBe("component");
    expect(c.jsx).toBe("<Greeting name='World' />");
  });

  it("compiles component with mixed import + inline from importsBlock", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      importsBlock: `import { useState } from "react"
export { PieChart } from "npm:recharts"
export function Counter() {
  const [count, setCount] = useState(0)
  return <div>{count}</div>
}`,
      children: [
        { type: "component", jsx: "<PieChart />", duration: 2 },
        { type: "component", jsx: "<Counter />", duration: 3 },
      ],
    });
    expect(compiled.children).toHaveLength(2);
    expect(compiled.children[0]).toMatchObject({ type: "component", jsx: "<PieChart />" });
    expect(compiled.children[1]).toMatchObject({ type: "component", jsx: "<Counter />" });
  });

  it("importsBlock overrides frontmatter imports", () => {
    const compiled = compileDescriptiveRoot({
      layout: "series",
      imports: [{ name: "OldComp", from: "npm:old" }],
      importsBlock: `export { PieChart } from "npm:recharts"`,
      children: [
        { type: "component", jsx: "<PieChart />", duration: 1 },
      ],
    });
    expect(compiled.children).toHaveLength(1);
    const c = compiled.children[0] as any;
    expect(c.type).toBe("component");
  });

  it("import statements in importsBlock do not interfere with component nodes", () => {
    // import statements should not cause errors even if the imported name
    // doesn't match any component JSX — they're internal deps
    const compiled = compileDescriptiveRoot({
      layout: "series",
      importsBlock: `import { something } from "react"
export { PieChart } from "npm:recharts"`,
      children: [
        { type: "component", jsx: "<PieChart />", duration: 2 },
      ],
    });
    expect(compiled.children).toHaveLength(1);
  });
});

describe("visual rhythm", () => {
  it("accepts independent music and exact final beat boundary", () => {
    const root = compileDescriptiveRoot({fps:30, layout:"series", children:[
      {type:"rhythm", id:"hook", spots:[0,.8333333333333334,1.7], duration:2.566666666666667,
       children:[{type:"image",src:"a.png"},{type:"image",src:"b.png"},{type:"image",src:"c.png"}]},
      {type:"image",src:"body.png",duration:1}
    ]});
    const hook=root.children[0] as any;
    expect(hook.src).toBeUndefined();
    expect(hook.children.map((c:any)=>[Math.round(c.start*30),Math.round(c.end*30)])).toEqual([[0,25],[25,51],[51,77]]);
    expect(hook.durationInSeconds).toBeCloseTo(77/30);
    expect(root.durationInSeconds).toBeCloseTo(107/30);
  });
  it("rejects overlapping, missing and subframe slots", () => {
    const make=(spots:number[],duration:number)=>compileDescriptiveRoot({fps:30,children:[
      {type:"rhythm",spots,duration,children:[{type:"image",src:"a.png"},{type:"image",src:"b.png"}]}
    ]});
    expect(()=>make([0,0],1)).toThrow(/spots/);
    expect(()=>make([0],1)).toThrow(/one spot/);
    expect(()=>make([0,.001],1)).toThrow(/output frame/);
    expect(()=>make([0,.5],.5)).toThrow(/duration/);
  });
});
