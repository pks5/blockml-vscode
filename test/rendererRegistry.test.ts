import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExtension, extensions, mock } from "vscode";
import { RendererRegistry } from "../src/preview/rendererRegistry";
import { blockInfo, genericManifest, machineManifest } from "./helpers";

describe("RendererRegistry", () => {
  let registry: RendererRegistry | undefined;

  beforeEach(() => {
    mock.reset();
  });

  afterEach(() => {
    registry?.dispose();
    registry = undefined;
  });

  function createRegistry(): RendererRegistry {
    registry = new RendererRegistry();
    return registry;
  }

  it("reads blockmlPreviews entries from all extensions", () => {
    extensions.all = [
      createExtension("blockml.blockml", { blockmlPreviews: [genericManifest()] }),
      createExtension("machineblocks.machineblocks", { blockmlPreviews: [machineManifest()] }),
      createExtension("other.extension"),
    ];
    const registry = createRegistry();
    expect(registry.get("blockml.generic")?.extension.id).toBe("blockml.blockml");
    expect(registry.get("machineblocks.preview")?.displayName).toBe("MachineBlocks 3D");
    expect(registry.get("missing")).toBeUndefined();
  });

  it("skips invalid and duplicate entries", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    extensions.all = [
      createExtension("a.a", {
        blockmlPreviews: [
          { id: "broken", displayName: "Broken", baseTypes: "not-an-array", script: "x.js" },
          { ...machineManifest(), style: 42 },
          machineManifest(),
        ],
      }),
      createExtension("b.b", { blockmlPreviews: [machineManifest()] }),
      createExtension("c.c", { blockmlPreviews: "not-an-array" }),
    ];
    const registry = createRegistry();
    expect(registry.get("broken")).toBeUndefined();
    expect(registry.get("machineblocks.preview")?.extension.id).toBe("a.a");
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("accepts renderer actions and rejects malformed or duplicate ones", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const actions = [
      { id: "downloadStl", title: "Download STL", icon: "$(cloud-download)" },
      { id: "download3mf", title: "Download 3MF" },
    ];
    extensions.all = [
      createExtension("a.a", {
        blockmlPreviews: [
          { ...machineManifest(), id: "bad.title", actions: [{ id: "x", title: 1 }] },
          { ...machineManifest(), id: "bad.icon", actions: [{ id: "x", title: "X", icon: 2 }] },
          { ...machineManifest(), id: "bad.list", actions: "x" },
          { ...machineManifest(), id: "bad.duplicate", actions: [actions[0], actions[0]] },
          { ...machineManifest(), actions },
        ],
      }),
    ];
    const registry = createRegistry();
    expect(registry.get("machineblocks.preview")?.actions).toEqual(actions);
    expect(["bad.title", "bad.icon", "bad.list", "bad.duplicate"].map((id) => registry.get(id))).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(warn).toHaveBeenCalledTimes(4);
  });

  describe("match", () => {
    beforeEach(() => {
      extensions.all = [
        createExtension("blockml.blockml", { blockmlPreviews: [genericManifest()] }),
        createExtension("machineblocks.machineblocks", { blockmlPreviews: [machineManifest()] }),
        createExtension("gears.gears", {
          blockmlPreviews: [
            {
              id: "gears.preview",
              displayName: "Gear",
              baseTypes: ["org.example.Gear", "org.blockml.bml.core.Block"],
              script: "gear.js",
            },
          ],
        }),
        createExtension("printable.printable", {
          blockmlPreviews: [
            {
              id: "printable.preview",
              displayName: "Printable",
              baseTypes: ["org.example.IPrintable"],
              script: "print.js",
            },
          ],
        }),
      ];
    });

    it("orders the Block itself, then base types nearest first, then contracts", () => {
      const matches = createRegistry().match(blockInfo({ contracts: ["org.example.IPrintable"] }));
      expect(matches.map(({ renderer, rank }) => [renderer.id, rank])).toEqual([
        ["gears.preview", 0],
        ["machineblocks.preview", 1],
        ["blockml.generic", 2],
        ["printable.preview", 3],
      ]);
    });

    it("returns nothing for files that are not Blocks", () => {
      const registry = createRegistry();
      expect(registry.match(undefined)).toEqual([]);
      expect(registry.match(blockInfo({ status: "notABlock" }))).toEqual([]);
      expect(registry.match(blockInfo({ fqn: undefined }))).toEqual([]);
    });

    it("skips renderers whose excludeTypes hit the Block, a base type, or a contract", () => {
      extensions.all = [
        createExtension("blockml.blockml", { blockmlPreviews: [genericManifest()] }),
        createExtension("machineblocks.machineblocks", {
          blockmlPreviews: [
            {
              ...machineManifest(),
              excludeTypes: ["org.example.Presets", "org.example.IConfig"],
            },
          ],
        }),
      ];
      const registry = createRegistry();
      const ids = (info: ReturnType<typeof blockInfo>) =>
        registry.match(info).map(({ renderer }) => renderer.id);

      expect(ids(blockInfo())).toEqual(["machineblocks.preview", "blockml.generic"]);
      expect(ids(blockInfo({ fqn: "org.example.Presets" }))).toEqual(["blockml.generic"]);
      expect(
        ids(blockInfo({ baseTypeChain: ["org.example.Presets", ...blockInfo().baseTypeChain] })),
      ).toEqual(["blockml.generic"]);
      expect(ids(blockInfo({ contracts: ["org.example.IConfig"] }))).toEqual(["blockml.generic"]);
    });

    it("rejects malformed excludeTypes", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      extensions.all = [
        createExtension("a.a", { blockmlPreviews: [{ ...machineManifest(), excludeTypes: [1] }] }),
      ];
      expect(createRegistry().get("machineblocks.preview")).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("omits the generic renderer when disabled", () => {
      mock.setConfiguration("blockml.preview.enableGenericPreview", false);
      const ids = createRegistry()
        .match(blockInfo())
        .map(({ renderer }) => renderer.id);
      expect(ids).not.toContain("blockml.generic");
      expect(ids).toContain("machineblocks.preview");
    });
  });

  it("re-reads renderers when extensions change", () => {
    const registry = createRegistry();
    const changed = vi.fn();
    registry.onDidChange(changed);
    expect(registry.get("machineblocks.preview")).toBeUndefined();

    mock.changeExtensions([
      createExtension("machineblocks.machineblocks", { blockmlPreviews: [machineManifest()] }),
    ]);

    expect(registry.get("machineblocks.preview")).toBeDefined();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("fires on generic preview setting changes only", () => {
    const registry = createRegistry();
    const changed = vi.fn();
    registry.onDidChange(changed);
    mock.setConfiguration("blockml.bml.trace.server", "verbose");
    expect(changed).not.toHaveBeenCalled();
    mock.setConfiguration("blockml.preview.enableGenericPreview", false);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("resolves renderer resources relative to the declaring extension", () => {
    extensions.all = [
      createExtension("machineblocks.machineblocks", { blockmlPreviews: [machineManifest()] }),
    ];
    const registry = createRegistry();
    const renderer = registry.get("machineblocks.preview")!;
    expect(registry.resourceUri(renderer, renderer.script).fsPath).toBe(
      "/extensions/machineblocks.machineblocks/media/preview.js",
    );
  });
});
