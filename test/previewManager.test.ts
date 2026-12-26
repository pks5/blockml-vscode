import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Range,
  Uri,
  ViewColumn,
  commands,
  createExtension,
  createTextDocument,
  createWebviewPanel,
  extensions,
  mock,
  window,
  workspace,
} from "vscode";
import type { ExtensionContext, WebviewPanel } from "vscode";
import type { BlockModelClient } from "../src/preview/blockModelClient";
import { PreviewManager } from "../src/preview/previewManager";
import {
  BLOCK_URI,
  blockInfo,
  blockModel,
  fakeModelClient,
  flush,
  genericManifest,
  machineManifest,
} from "./helpers";

type Panel = ReturnType<typeof createWebviewPanel>;

describe("PreviewManager", () => {
  const uri = Uri.parse(BLOCK_URI);
  let client: ReturnType<typeof fakeModelClient>;
  let manager: PreviewManager | undefined;
  let panels: Panel[];

  beforeEach(() => {
    mock.reset();
    extensions.all = [
      Object.assign(createExtension("blockml.blockml", { blockmlPreviews: [genericManifest()] }), {
        isActive: true,
      }),
      createExtension("machineblocks.machineblocks", { blockmlPreviews: [machineManifest()] }),
    ];
    panels = [];
    window.createWebviewPanel.mockImplementation(() => {
      const panel = createWebviewPanel();
      panels.push(panel);
      return panel;
    });
    client = fakeModelClient();
  });

  afterEach(() => {
    manager?.dispose();
    manager = undefined;
    vi.useRealTimers();
  });

  function createManager(): PreviewManager {
    const context = {
      extensionUri: Uri.file("/extensions/blockml.blockml"),
      subscriptions: [],
    } as unknown as ExtensionContext;
    manager = new PreviewManager(context, client as unknown as BlockModelClient);
    return manager;
  }

  async function run(command: string, ...args: unknown[]): Promise<void> {
    await mock.command(command)!(...args);
    await flush();
  }

  function setContextCalls(): unknown[] {
    return commands.executeCommand.mock.calls
      .filter(([id]) => id === "setContext")
      .map(([, , value]) => value);
  }

  it("registers preview commands and the panel serializer", () => {
    createManager();
    for (const id of [
      "blockml.preview.open",
      "blockml.preview.openToSide",
      "blockml.preview.showSource",
      "blockml.preview.refresh",
      "blockml.preview.selectRenderer",
      "blockml.preview.runAction",
    ]) {
      expect(mock.command(id), id).toBeTypeOf("function");
    }
    expect(window.registerWebviewPanelSerializer).toHaveBeenCalledWith(
      "blockml.preview",
      expect.anything(),
    );
  });

  describe("open", () => {
    it("opens the most specific renderer for the resource", async () => {
      createManager();
      await run("blockml.preview.open", uri);

      expect(window.createWebviewPanel).toHaveBeenCalledWith(
        "blockml.preview",
        "Gear.bml",
        { viewColumn: ViewColumn.Active, preserveFocus: false },
        { enableScripts: true },
      );
      expect(panels[0]!.title).toBe("MachineBlocks 3D: Gear.bml");
    });

    it("opens to the side without taking focus", async () => {
      createManager();
      await run("blockml.preview.openToSide", uri);
      expect(window.createWebviewPanel).toHaveBeenCalledWith(
        "blockml.preview",
        "Gear.bml",
        { viewColumn: ViewColumn.Beside, preserveFocus: true },
        { enableScripts: true },
      );
    });

    it("reveals an existing preview instead of opening a second one", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      await run("blockml.preview.open", uri);
      await run("blockml.preview.openToSide", uri);

      expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
      expect(panels[0]!.reveal).toHaveBeenNthCalledWith(1, ViewColumn.Active);
      expect(panels[0]!.reveal).toHaveBeenNthCalledWith(2, undefined);
    });

    it("falls back to the active editor", async () => {
      createManager();
      mock.setActiveEditor(createTextDocument(uri));
      await run("blockml.preview.open");
      expect(window.createWebviewPanel).toHaveBeenCalledTimes(1);
    });

    it("asks for a BML file when there is nothing to preview", async () => {
      createManager();
      await run("blockml.preview.open");
      expect(window.showInformationMessage).toHaveBeenCalledWith(
        "Open a BML file to show its preview.",
      );
    });

    it("warns when the language server is unavailable", async () => {
      client.isAvailable.mockResolvedValue(false);
      createManager();
      await run("blockml.preview.open", uri);
      expect(window.showWarningMessage).toHaveBeenCalled();
      expect(window.createWebviewPanel).not.toHaveBeenCalled();
    });

    it("reports when no renderer supports the Block", async () => {
      client.blockInfo.mockResolvedValue(blockInfo({ baseTypeChain: [] }));
      mock.setConfiguration("blockml.preview.enableGenericPreview", false);
      createManager();
      await run("blockml.preview.open", uri);
      expect(window.showInformationMessage).toHaveBeenCalledWith(
        "No preview renderer supports org.example.Gear.",
      );
    });

    it("names the file when the server returns no Block info", async () => {
      client.blockInfo.mockResolvedValue(undefined);
      createManager();
      await run("blockml.preview.open", uri);
      expect(window.showInformationMessage).toHaveBeenCalledWith(
        "No preview renderer supports Gear.bml.",
      );
    });
  });

  describe("preview commands", () => {
    it("shows the source in its visible column or the first column", async () => {
      createManager();
      await run("blockml.preview.open", uri);

      await run("blockml.preview.showSource");
      expect(window.showTextDocument).toHaveBeenLastCalledWith(uri, {
        viewColumn: ViewColumn.One,
        selection: undefined,
      });

      window.visibleTextEditors = [{ document: createTextDocument(uri), viewColumn: ViewColumn.Two }];
      await run("blockml.preview.showSource");
      expect(window.showTextDocument).toHaveBeenLastCalledWith(uri, {
        viewColumn: ViewColumn.Two,
        selection: undefined,
      });
    });

    it("ignores preview commands when no preview is active", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      panels[0]!.setActive(false);

      await run("blockml.preview.showSource");
      await run("blockml.preview.refresh");
      await run("blockml.preview.selectRenderer");

      expect(window.showTextDocument).not.toHaveBeenCalled();
      expect(client.blockModel).not.toHaveBeenCalled();
      expect(window.showQuickPick).not.toHaveBeenCalled();
    });

    it("refreshes the active preview", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      await run("blockml.preview.refresh");
      expect(client.blockModel).toHaveBeenCalledWith(uri);
      expect(panels[0]!.webview.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: "update" }),
      );
    });

    it("switches renderers through the picker", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      window.showQuickPick.mockImplementationOnce(async (items: any[]) => items[1]);

      await run("blockml.preview.selectRenderer");

      const items = (window.showQuickPick.mock.calls[0] as any[])[0];
      expect(items.map((item: any) => [item.label, item.description])).toEqual([
        ["MachineBlocks 3D", "current"],
        ["Block Overview", "blockml.blockml"],
      ]);
      expect(panels[0]!.title).toBe("Block Overview: Gear.bml");
    });

    it("keeps the renderer when the picker is cancelled", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      await run("blockml.preview.selectRenderer");
      expect(panels[0]!.title).toBe("MachineBlocks 3D: Gear.bml");
    });
  });

  describe("revealSource", () => {
    it("opens the file of the location at its position", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      panels[0]!.receive({
        type: "revealSource",
        location: { file: "/workspace/blocks/Base.bml", line: 12, column: 5 },
      });
      await flush();
      expect(window.showTextDocument).toHaveBeenCalledWith(Uri.file("/workspace/blocks/Base.bml"), {
        viewColumn: ViewColumn.One,
        selection: new Range(11, 4, 11, 4),
      });
    });

    it("uses the previewed file for relative locations", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      panels[0]!.receive({ type: "revealSource", location: { file: "Gear.bml", line: 1, column: 1 } });
      await flush();
      expect(window.showTextDocument).toHaveBeenCalledWith(uri, {
        viewColumn: ViewColumn.One,
        selection: new Range(0, 0, 0, 0),
      });
    });

    it("opens the previewed file without a valid location", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      panels[0]!.receive({ type: "revealSource", location: { line: "x" } });
      await flush();
      expect(window.showTextDocument).toHaveBeenCalledWith(uri, {
        viewColumn: ViewColumn.One,
        selection: undefined,
      });
    });
  });

  describe("isStale", () => {
    it("compares the model version with the open document", () => {
      const manager = createManager();
      workspace.textDocuments = [createTextDocument(uri, "", { version: 3 })];
      expect(manager.isStale(blockModel({ version: 2 }))).toBe(true);
      expect(manager.isStale(blockModel({ version: 3 }))).toBe(false);
      expect(manager.isStale(blockModel({ version: null }))).toBe(false);
      workspace.textDocuments = [];
      expect(manager.isStale(blockModel({ version: 2 }))).toBe(false);
    });
  });

  describe("restore", () => {
    function serializer() {
      return (window.registerWebviewPanelSerializer.mock.calls[0] as any[])[1];
    }

    it("restores a preview with its saved renderer", async () => {
      createManager();
      const panel = createWebviewPanel();
      await serializer().deserializeWebviewPanel(panel as unknown as WebviewPanel, {
        uri: BLOCK_URI,
        rendererId: "blockml.generic",
      });
      expect(panel.title).toBe("Block Overview: Gear.bml");
      await run("blockml.preview.refresh");
      expect(client.blockModel).toHaveBeenCalled();
    });

    it("falls back to the best renderer when the saved one is gone", async () => {
      createManager();
      const panel = createWebviewPanel();
      await serializer().deserializeWebviewPanel(panel as unknown as WebviewPanel, {
        uri: BLOCK_URI,
        rendererId: "uninstalled.preview",
      });
      expect(panel.title).toBe("MachineBlocks 3D: Gear.bml");
    });

    it("closes panels it cannot restore", async () => {
      createManager();
      const withoutState = createWebviewPanel();
      await serializer().deserializeWebviewPanel(withoutState as unknown as WebviewPanel, undefined);
      expect(withoutState.dispose).toHaveBeenCalled();

      client.isAvailable.mockResolvedValue(false);
      const withoutServer = createWebviewPanel();
      await serializer().deserializeWebviewPanel(withoutServer as unknown as WebviewPanel, {
        uri: BLOCK_URI,
      });
      expect(withoutServer.dispose).toHaveBeenCalled();
      expect(window.showWarningMessage).not.toHaveBeenCalled();
    });
  });

  describe("context key", () => {
    it("tracks whether a renderer supports the active editor", async () => {
      vi.useFakeTimers();
      createManager();
      await vi.advanceTimersByTimeAsync(0);
      expect(setContextCalls()).toEqual([false]);

      mock.setActiveEditor(createTextDocument(uri));
      await vi.advanceTimersByTimeAsync(0);
      expect(setContextCalls().at(-1)).toBe(true);

      mock.setActiveEditor(createTextDocument(Uri.file("/README.md"), "", { languageId: "markdown" }));
      await vi.advanceTimersByTimeAsync(0);
      expect(setContextCalls().at(-1)).toBe(false);
      expect(commands.executeCommand).toHaveBeenCalledWith(
        "setContext",
        "blockml.previewAvailable",
        false,
      );
    });

    it("updates once the language server is ready for an editor open at startup", async () => {
      vi.useFakeTimers();
      let ready!: (available: boolean) => void;
      client.isAvailable.mockImplementation(
        () => new Promise<boolean>((resolve) => (ready = resolve)),
      );
      client.blockInfo.mockResolvedValueOnce(undefined);
      mock.setActiveEditor(createTextDocument(uri));
      createManager();
      await vi.advanceTimersByTimeAsync(0);
      expect(setContextCalls()).toEqual([false]);

      ready(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(setContextCalls()).toEqual([false, true]);
    });

    it("updates after edits to the active document, debounced", async () => {
      vi.useFakeTimers();
      createManager();
      const document = createTextDocument(uri);
      mock.setActiveEditor(document);
      await vi.advanceTimersByTimeAsync(0);
      client.blockInfo.mockClear();

      mock.changeTextDocument(document);
      mock.changeTextDocument(document);
      await vi.advanceTimersByTimeAsync(299);
      expect(client.blockInfo).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(client.blockInfo).toHaveBeenCalledTimes(1);
    });
  });

  describe("live refresh", () => {
    it("refreshes a preview after edits to its file", async () => {
      vi.useFakeTimers();
      mock.setConfiguration("blockml.preview.updateDelay", 100);
      createManager();
      await run("blockml.preview.open", uri);
      client.blockModel.mockClear();

      mock.changeTextDocument(createTextDocument(Uri.file("/other.bml")));
      mock.changeTextDocument(createTextDocument(Uri.file("/notes.md"), "", { languageId: "markdown" }));
      mock.changeTextDocument(createTextDocument(uri));
      mock.changeTextDocument(createTextDocument(uri));
      await vi.advanceTimersByTimeAsync(100);

      expect(client.blockModel).toHaveBeenCalledTimes(1);
      expect(client.blockModel).toHaveBeenCalledWith(uri);
    });

    it("refreshes all previews when the model changes", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      await run("blockml.preview.open", Uri.file("/workspace/blocks/Other.bml"));
      client.blockModel.mockClear();

      client.fireModelChanged();
      await flush();

      expect(client.blockModel).toHaveBeenCalledTimes(2);
    });

    it("forgets closed previews", async () => {
      vi.useFakeTimers();
      createManager();
      await run("blockml.preview.open", uri);
      mock.changeTextDocument(createTextDocument(uri));
      panels[0]!.dispose();
      client.blockModel.mockClear();

      await vi.advanceTimersByTimeAsync(1000);
      client.fireModelChanged();
      await run("blockml.preview.open", uri);

      expect(client.blockModel).not.toHaveBeenCalled();
      expect(window.createWebviewPanel).toHaveBeenCalledTimes(2);
    });
  });

  describe("api", () => {
    it("exposes model access with the API version", async () => {
      const api = createManager().api();
      expect(api.apiVersion).toBe(1);
      expect(await api.getBlockInfo(uri)).toEqual(blockInfo());
      expect(await api.getBlockModel(uri)).toEqual(blockModel());
      await api.getBlockModel(uri, { includeTypeDescriptions: true });
      expect(client.blockModel).toHaveBeenLastCalledWith(uri, { includeTypeDescriptions: true });
    });

    it("registers host providers and refreshes their previews", async () => {
      const manager = createManager();
      await run("blockml.preview.open", uri);
      client.blockModel.mockClear();
      const provider = { prepare: vi.fn(() => "prepared") };

      const registration = manager.api().registerPreviewProvider("machineblocks.preview", provider);
      manager.api().registerPreviewProvider("other.preview", {});
      await flush();

      expect(manager.providerFor("machineblocks.preview")).toBe(provider);
      expect(client.blockModel).toHaveBeenCalledTimes(1);
      registration.dispose();
      expect(manager.providerFor("machineblocks.preview")).toBeUndefined();
    });

    it("keeps a newer provider when an older registration is disposed", () => {
      const manager = createManager();
      const first = manager.api().registerPreviewProvider("machineblocks.preview", {});
      const second = {};
      manager.api().registerPreviewProvider("machineblocks.preview", second);
      first.dispose();
      expect(manager.providerFor("machineblocks.preview")).toBe(second);
    });
  });

  describe("actions", () => {
    const stl = { id: "downloadStl", title: "Download STL", icon: "$(cloud-download)" };
    const threeMf = { id: "download3mf", title: "Download 3MF" };

    function withActions(actions: object[]) {
      extensions.all[1] = createExtension("machineblocks.machineblocks", {
        blockmlPreviews: [{ ...machineManifest(), actions }],
      });
    }

    function actionsContext(): unknown[] {
      return commands.executeCommand.mock.calls
        .filter(([id, key]) => id === "setContext" && key === "blockml.previewHasActions")
        .map(([, , value]) => value);
    }

    it("tracks whether the active preview's renderer has actions", async () => {
      withActions([stl]);
      createManager();
      await run("blockml.preview.open", uri);
      expect(actionsContext().at(-1)).toBe(true);

      window.showQuickPick.mockImplementationOnce(async (items: any[]) => items[1]);
      await run("blockml.preview.selectRenderer");
      expect(actionsContext().at(-1)).toBe(false);

      panels[0]!.setActive(false);
      panels[0]!.dispose();
      expect(actionsContext().at(-1)).toBe(false);
    });

    it("runs the only action directly", async () => {
      withActions([stl]);
      const manager = createManager();
      const provider = { onDidRunAction: vi.fn() };
      manager.api().registerPreviewProvider("machineblocks.preview", provider);
      await run("blockml.preview.open", uri);

      await run("blockml.preview.runAction");

      expect(window.showQuickPick).not.toHaveBeenCalled();
      expect(provider.onDidRunAction).toHaveBeenCalledWith("downloadStl", expect.anything());
      expect(panels[0]!.webview.postMessage).toHaveBeenCalledWith({
        type: "action",
        actionId: "downloadStl",
      });
    });

    it("offers a picker with the renderer's action titles", async () => {
      withActions([stl, threeMf]);
      const manager = createManager();
      const provider = { onDidRunAction: vi.fn() };
      manager.api().registerPreviewProvider("machineblocks.preview", provider);
      await run("blockml.preview.open", uri);

      await run("blockml.preview.runAction");
      expect(provider.onDidRunAction).not.toHaveBeenCalled();
      const items = (window.showQuickPick.mock.calls[0] as any[])[0];
      expect(items.map((item: any) => item.label)).toEqual([
        "$(cloud-download) Download STL",
        "Download 3MF",
      ]);

      window.showQuickPick.mockImplementationOnce(async (items: any[]) => items[1]);
      await run("blockml.preview.runAction");
      expect(provider.onDidRunAction).toHaveBeenCalledWith("download3mf", expect.anything());
    });

    it("runs an action by id and offers the picker for other arguments", async () => {
      withActions([stl, threeMf]);
      const manager = createManager();
      const provider = { onDidRunAction: vi.fn() };
      manager.api().registerPreviewProvider("machineblocks.preview", provider);
      await run("blockml.preview.open", uri);

      await run("blockml.preview.runAction", "download3mf");
      expect(provider.onDidRunAction).toHaveBeenCalledWith("download3mf", expect.anything());
      expect(window.showQuickPick).not.toHaveBeenCalled();

      await run("blockml.preview.runAction", "missing");
      await run("blockml.preview.runAction", { webview: "blockml.preview" });
      expect(window.showQuickPick).toHaveBeenCalledTimes(2);
      expect(window.showWarningMessage).not.toHaveBeenCalled();
      expect(provider.onDidRunAction).toHaveBeenCalledTimes(1);
    });

    it("ignores the panel identifier passed by the editor title button", async () => {
      withActions([stl]);
      const manager = createManager();
      const provider = { onDidRunAction: vi.fn() };
      manager.api().registerPreviewProvider("machineblocks.preview", provider);
      await run("blockml.preview.open", uri);

      await run(
        "blockml.preview.runAction",
        "webview-panel:webview-panel/webview-blockml.preview-0b31d82d",
      );

      expect(window.showWarningMessage).not.toHaveBeenCalled();
      expect(provider.onDidRunAction).toHaveBeenCalledWith("downloadStl", expect.anything());
    });

    it("reports when there is no action to run", async () => {
      createManager();
      await run("blockml.preview.runAction");
      await run("blockml.preview.open", uri);
      await run("blockml.preview.runAction");
      expect(window.showInformationMessage).toHaveBeenCalledTimes(2);
      expect(window.showInformationMessage).toHaveBeenCalledWith(
        "The active preview has no actions.",
      );
    });

    it("shows provider failures", async () => {
      withActions([stl]);
      const manager = createManager();
      manager.api().registerPreviewProvider("machineblocks.preview", {
        onDidRunAction: () => Promise.reject(new Error("no mesh")),
      });
      await run("blockml.preview.open", uri);
      await run("blockml.preview.runAction");
      await flush();
      expect(window.showErrorMessage).toHaveBeenCalledWith("Download STL failed: Error: no mesh");
    });

    it("updates the context key when renderers change", async () => {
      createManager();
      await run("blockml.preview.open", uri);
      expect(actionsContext().at(-1)).toBe(false);
      withActions([stl]);
      mock.changeExtensions([...extensions.all]);
      expect(actionsContext().at(-1)).toBe(true);
    });
  });

  describe("one add-on with several Block types", () => {
    const BLOCK = "com.machineblocks.bml.core.Block";
    const PRESETS = "com.machineblocks.bml.core.BlockPresets";
    const CONFIG_SET = "com.machineblocks.bml.core.ConfigSet";
    const brick = Uri.file("/workspace/blocks/Brick.bml");
    const presets = Uri.file("/workspace/blocks/BrickPresets.bml");
    const configSet = Uri.file("/workspace/blocks/DefaultConfigSet.bml");

    beforeEach(() => {
      extensions.all = [
        Object.assign(createExtension("blockml.blockml", { blockmlPreviews: [genericManifest()] }), {
          isActive: true,
        }),
        createExtension("machineblocks.machineblocks", {
          blockmlPreviews: [
            {
              id: "machineblocks.model",
              displayName: "MachineBlocks 3D",
              baseTypes: [BLOCK],
              excludeTypes: [PRESETS, CONFIG_SET],
              script: "./dist/preview.js",
              actions: [{ id: "downloadStl", title: "Download STL" }],
            },
            {
              id: "machineblocks.presets",
              displayName: "MachineBlocks Presets",
              baseTypes: [PRESETS],
              script: "./dist/preview.js",
            },
          ],
        }),
      ];
      const chains: Record<string, string[]> = {
        [brick.toString()]: ["com.machineblocks.bml.core.CompositeBlock", BLOCK],
        [presets.toString()]: [PRESETS, BLOCK],
        [configSet.toString()]: [CONFIG_SET, BLOCK],
      };
      client.blockInfo.mockImplementation(async (target: Uri) =>
        blockInfo({
          uri: target.toString(),
          fqn: `com.acme.${target.path.split("/").pop()!.replace(".bml", "")}`,
          baseTypeChain: [...chains[target.toString()]!, "org.blockml.bml.core.Block"],
        }),
      );
    });

    it("opens a different preview per Block type, sharing one script", async () => {
      createManager();
      await run("blockml.preview.open", brick);
      await run("blockml.preview.open", presets);
      await run("blockml.preview.open", configSet);

      expect(panels.map((panel) => panel.title)).toEqual([
        "MachineBlocks 3D: Brick.bml",
        "MachineBlocks Presets: BrickPresets.bml",
        "Block Overview: DefaultConfigSet.bml",
      ]);
      expect(panels[0]!.webview.html).toContain("machineblocks.machineblocks/dist/preview.js");
      expect(panels[1]!.webview.html).toContain("machineblocks.machineblocks/dist/preview.js");
    });

    it("keeps host providers and actions per renderer", async () => {
      const manager = createManager();
      const model = { prepare: vi.fn(() => "scad") };
      const table = { prepare: vi.fn(() => "json") };
      manager.api().registerPreviewProvider("machineblocks.model", model);
      manager.api().registerPreviewProvider("machineblocks.presets", table);

      await run("blockml.preview.open", brick);
      panels[0]!.receive({ type: "ready" });
      await run("blockml.preview.open", presets);
      panels[1]!.receive({ type: "ready" });
      await flush();

      expect(model.prepare).toHaveBeenCalledTimes(1);
      expect(table.prepare).toHaveBeenCalledTimes(1);
      expect(commands.executeCommand).toHaveBeenLastCalledWith(
        "setContext",
        "blockml.previewHasActions",
        false,
      );
      panels[1]!.setActive(false);
      panels[0]!.setActive(true);
      expect(commands.executeCommand).toHaveBeenLastCalledWith(
        "setContext",
        "blockml.previewHasActions",
        true,
      );
    });
  });

  describe("refreshPreviews", () => {
    it("refreshes the previews of one file or all previews", async () => {
      const manager = createManager();
      const other = Uri.file("/workspace/blocks/Other.bml");
      await run("blockml.preview.open", uri);
      await run("blockml.preview.open", other);
      client.blockModel.mockClear();

      await manager.api().refreshPreviews(uri);
      expect(client.blockModel.mock.calls).toEqual([[uri]]);

      client.blockModel.mockClear();
      await manager.api().refreshPreviews();
      expect(client.blockModel).toHaveBeenCalledTimes(2);
    });
  });

  describe("saveFile", () => {
    const target = Uri.file("/workspace/blocks/org/example/Gear.stl");

    async function openPreview(manager: PreviewManager) {
      await run("blockml.preview.open", uri);
      const preview = [...(manager as any).previews][0];
      return preview;
    }

    it("asks for a target next to the previewed file and writes bytes", async () => {
      const manager = createManager();
      const preview = await openPreview(manager);
      window.showSaveDialog.mockResolvedValueOnce(target);
      const data = new Uint8Array([1, 2, 3]);

      const saved = await manager.saveFile(preview, {
        suggestedName: "../Gear.stl",
        data,
        filters: { STL: ["stl"] },
      });

      expect(saved).toBe(target);
      expect(window.showSaveDialog).toHaveBeenCalledWith({
        defaultUri: target,
        filters: { STL: ["stl"] },
      });
      expect(workspace.fs.writeFile).toHaveBeenCalledWith(target, data);
    });

    it("encodes text and array buffers", async () => {
      const manager = createManager();
      const preview = await openPreview(manager);
      window.showSaveDialog.mockResolvedValue(target);

      await manager.saveFile(preview, { suggestedName: "a.json", data: "{}" });
      expect(workspace.fs.writeFile).toHaveBeenLastCalledWith(target, new TextEncoder().encode("{}"));

      await manager.saveFile(preview, { suggestedName: "a.bin", data: new Uint8Array([9]).buffer });
      expect(workspace.fs.writeFile).toHaveBeenLastCalledWith(target, new Uint8Array([9]));
    });

    it("returns undefined when the user cancels", async () => {
      const manager = createManager();
      const preview = await openPreview(manager);
      expect(await manager.saveFile(preview, { suggestedName: "a.stl", data: "" })).toBeUndefined();
      expect(workspace.fs.writeFile).not.toHaveBeenCalled();
    });

    it("rejects invalid options", async () => {
      const manager = createManager();
      const preview = await openPreview(manager);
      for (const options of [
        undefined,
        { suggestedName: "", data: "" },
        { suggestedName: "a", data: 1 },
        { suggestedName: "a", data: "", filters: { STL: "stl" } },
        { suggestedName: "a", data: "", filters: { STL: [1] } },
      ]) {
        await expect(manager.saveFile(preview, options)).rejects.toThrow("saveFile needs");
      }
      expect(window.showSaveDialog).not.toHaveBeenCalled();
    });

    it("reports write failures", async () => {
      const manager = createManager();
      const preview = await openPreview(manager);
      window.showSaveDialog.mockResolvedValueOnce(target);
      workspace.fs.writeFile.mockRejectedValueOnce(new Error("read-only"));

      await expect(manager.saveFile(preview, { suggestedName: "a.stl", data: "" })).rejects.toThrow(
        "read-only",
      );
      expect(window.showErrorMessage).toHaveBeenCalledWith(
        `Could not save ${target.fsPath}: Error: read-only`,
      );
    });
  });

  it("closes previews on dispose", async () => {
    const manager = createManager();
    await run("blockml.preview.open", uri);
    manager.dispose();
    expect(panels[0]!.dispose).toHaveBeenCalled();
    expect(mock.command("blockml.preview.open")).toBeUndefined();
  });
});
