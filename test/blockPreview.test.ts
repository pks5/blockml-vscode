import { beforeEach, describe, expect, it, vi } from "vitest";
import { Uri, createExtension, createWebviewPanel, extensions, mock } from "vscode";
import type { WebviewPanel } from "vscode";
import type { BlockModel, PreviewHostProvider } from "../src/api";
import { BlockPreview, type BlockPreviewHost } from "../src/preview/blockPreview";
import type { BlockModelClient } from "../src/preview/blockModelClient";
import { RendererRegistry, type RegisteredRenderer } from "../src/preview/rendererRegistry";
import { BLOCK_URI, blockModel, fakeModelClient, flush, genericManifest, machineManifest } from "./helpers";

describe("BlockPreview", () => {
  let registry: RendererRegistry;
  let generic: RegisteredRenderer;
  let machine: RegisteredRenderer;
  let client: ReturnType<typeof fakeModelClient>;
  let provider: PreviewHostProvider | undefined;
  let host: BlockPreviewHost & {
    revealSource: ReturnType<typeof vi.fn>;
    isStale: ReturnType<typeof vi.fn>;
    saveFile: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    mock.reset();
    extensions.all = [
      Object.assign(createExtension("blockml.blockml", { blockmlPreviews: [genericManifest()] }), {
        isActive: true,
      }),
      createExtension("machineblocks.machineblocks", {
        blockmlPreviews: [{ ...machineManifest(), style: "./media/preview.css" }],
      }),
    ];
    registry = new RendererRegistry();
    generic = registry.get("blockml.generic")!;
    machine = registry.get("machineblocks.preview")!;
    client = fakeModelClient();
    provider = undefined;
    host = {
      extensionUri: Uri.file("/extensions/blockml.blockml"),
      client: client as unknown as BlockModelClient,
      registry,
      providerFor: () => provider,
      isStale: vi.fn(() => false),
      revealSource: vi.fn(),
      saveFile: vi.fn(async () => undefined),
    };
  });

  function open(renderer = generic) {
    const panel = createWebviewPanel();
    const preview = new BlockPreview(
      panel as unknown as WebviewPanel,
      Uri.parse(BLOCK_URI),
      renderer,
      host,
    );
    return { panel, preview };
  }

  function lastMessage(panel: ReturnType<typeof createWebviewPanel>) {
    return panel.webview.postMessage.mock.calls.at(-1)?.[0];
  }

  describe("html", () => {
    it("loads host and renderer assets under a nonce-based CSP", () => {
      const { panel } = open(machine);
      const html = panel.webview.html;
      const nonce = /'nonce-([^']+)'/.exec(html)?.[1];

      expect(nonce).toBeTruthy();
      expect(html).toContain(`<script nonce="${nonce}" src="vscode-webview://test/extensions/blockml.blockml/media/preview/host.js">`);
      expect(html).toContain(
        `<script nonce="${nonce}" src="vscode-webview://test/extensions/machineblocks.machineblocks/media/preview.js">`,
      );
      expect(html).toContain('href="vscode-webview://test/extensions/machineblocks.machineblocks/media/preview.css"');
      expect(html).toContain("default-src 'none'");
      expect(html).toContain(
        `script-src 'nonce-${nonce}' vscode-webview://test 'wasm-unsafe-eval' blob:`,
      );
      expect(html).toContain("worker-src vscode-webview://test blob:");
      expect(html).toContain("connect-src vscode-webview://test");
      expect(html).toContain('data-renderer-id="machineblocks.preview"');
      expect(html).toContain(`data-uri="${BLOCK_URI}"`);
    });

    it("titles the tab with renderer name and file name", () => {
      const { panel } = open(machine);
      expect(panel.title).toBe("MachineBlocks 3D: Gear.bml");
    });

    it("allows resources from this extension's media and the renderer extension only", () => {
      const { panel } = open(machine);
      expect(panel.webview.options.enableScripts).toBe(true);
      expect(panel.webview.options.localResourceRoots?.map((uri) => uri.fsPath)).toEqual([
        "/extensions/blockml.blockml/media/preview",
        "/extensions/machineblocks.machineblocks",
      ]);
    });

    it("also allows the resource roots of the provider", () => {
      provider = { localResourceRoots: () => [Uri.file("/storage/machineblocks.machineblocks")] };
      const { panel, preview } = open(machine);
      expect(panel.webview.options.localResourceRoots?.map((uri) => uri.fsPath)).toEqual([
        "/extensions/blockml.blockml/media/preview",
        "/extensions/machineblocks.machineblocks",
        "/storage/machineblocks.machineblocks",
      ]);
      expect(preview.asWebviewUri(Uri.file("/storage/machineblocks.machineblocks/engine.wasm")).toString()).toBe(
        "vscode-webview://test/storage/machineblocks.machineblocks/engine.wasm",
      );
    });

    it("omits the stylesheet link when the renderer has no style", () => {
      extensions.all[1]!.packageJSON = { contributes: { blockmlPreviews: [machineManifest()] } };
      const { panel } = open(new RendererRegistry().get("machineblocks.preview"));
      expect(panel.webview.html).not.toContain("media/preview.css");
    });

    it("escapes attribute values", () => {
      const panel = createWebviewPanel();
      new BlockPreview(
        panel as unknown as WebviewPanel,
        Uri.parse('file:///tmp/a"<b>.bml'),
        generic,
        host,
      );
      expect(panel.webview.html).toContain("data-uri=\"file:///tmp/a&quot;&lt;b&gt;.bml\"");
    });
  });

  describe("refresh", () => {
    it("posts the model on ready", async () => {
      const { panel } = open();
      panel.receive({ type: "ready" });
      await flush();
      expect(lastMessage(panel)).toEqual({ type: "update", data: { ...blockModel(), prepared: undefined } });
    });

    it("reports a missing model", async () => {
      client.blockModel.mockResolvedValueOnce(undefined);
      const { panel, preview } = open();
      await preview.refresh();
      expect(lastMessage(panel)).toMatchObject({ type: "unavailable" });
    });

    it("drops stale models", async () => {
      host.isStale.mockReturnValue(true);
      const { panel, preview } = open();
      await preview.refresh();
      expect(panel.webview.postMessage).not.toHaveBeenCalled();
    });

    it("ignores responses that were overtaken by a newer refresh", async () => {
      let resolveFirst: (model: BlockModel) => void = () => {};
      client.blockModel
        .mockImplementationOnce(() => new Promise((resolve) => (resolveFirst = resolve)))
        .mockResolvedValueOnce(blockModel({ version: 2 }));
      const { panel, preview } = open();

      const first = preview.refresh();
      await preview.refresh();
      resolveFirst(blockModel({ version: 1 }));
      await first;

      expect(panel.webview.postMessage).toHaveBeenCalledTimes(1);
      expect(lastMessage(panel).data.version).toBe(2);
    });

    it("activates the renderer extension and passes prepared data", async () => {
      provider = { prepare: vi.fn(async () => ({ mesh: 42 })) };
      const { panel, preview } = open(machine);

      await preview.refresh();

      expect(machine.extension.activate).toHaveBeenCalled();
      expect(provider.prepare).toHaveBeenCalledWith(blockModel(), expect.anything(), preview);
      expect(lastMessage(panel).data.prepared).toEqual({ mesh: 42 });
    });

    it("rebuilds the page instead of preparing when the provider's resource roots changed", async () => {
      const { panel, preview } = open(machine);
      const before = panel.webview.html;
      provider = {
        prepare: vi.fn(async () => ({ mesh: 42 })),
        localResourceRoots: () => [Uri.file("/storage/machineblocks.machineblocks/engines")],
      };

      await preview.refresh();

      expect(provider.prepare).not.toHaveBeenCalled();
      expect(panel.webview.postMessage).not.toHaveBeenCalled();
      expect(panel.webview.html).not.toBe(before);
      expect(panel.webview.options.localResourceRoots?.map((uri) => uri.fsPath)).toEqual([
        "/extensions/blockml.blockml/media/preview",
        "/extensions/machineblocks.machineblocks",
        "/storage/machineblocks.machineblocks/engines",
      ]);

      const rebuilt = panel.webview.html;
      await preview.refresh();
      expect(provider.prepare).toHaveBeenCalledTimes(1);
      expect(panel.webview.html).toBe(rebuilt);
      expect(lastMessage(panel).data.prepared).toEqual({ mesh: 42 });
    });

    it("ignores failing resource roots", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      provider = {
        prepare: vi.fn(async () => ({ mesh: 42 })),
        localResourceRoots: () => {
          throw new Error("no storage");
        },
      };
      const { panel, preview } = open(machine);
      await preview.refresh();
      expect(panel.webview.options.localResourceRoots).toHaveLength(2);
      expect(lastMessage(panel).data.prepared).toEqual({ mesh: 42 });
    });

    it("does not call prepare without a document", async () => {
      provider = { prepare: vi.fn() };
      client.blockModel.mockResolvedValueOnce(blockModel({ status: "parseError", document: undefined }));
      const { panel, preview } = open(machine);
      await preview.refresh();
      expect(provider.prepare).not.toHaveBeenCalled();
      expect(lastMessage(panel)).toMatchObject({ type: "update", data: { status: "parseError" } });
    });

    it("reports prepare failures", async () => {
      provider = { prepare: vi.fn(async () => Promise.reject(new Error("openscad missing"))) };
      const { panel, preview } = open(machine);
      await preview.refresh();
      expect(lastMessage(panel)).toMatchObject({
        type: "unavailable",
        message: expect.stringContaining("openscad missing"),
      });
    });

    it("still renders when the renderer extension fails to activate", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      machine.extension.activate = vi.fn(async () => Promise.reject(new Error("crash")));
      const { panel, preview } = open(machine);
      await preview.refresh();
      expect(lastMessage(panel)).toMatchObject({ type: "update" });
    });

    it("does nothing after dispose", async () => {
      const { panel, preview } = open();
      const pending = preview.refresh();
      preview.dispose();
      await pending;
      expect(panel.webview.postMessage).not.toHaveBeenCalled();
    });
  });

  describe("messages", () => {
    it("forwards revealSource to the host", () => {
      const { panel, preview } = open();
      const location = { file: "/x.bml", line: 3, column: 1 };
      panel.receive({ type: "revealSource", location });
      expect(host.revealSource).toHaveBeenCalledWith(preview, location);
    });

    it("routes renderer messages to the provider and back", async () => {
      provider = { onDidReceiveMessage: vi.fn() };
      const { panel, preview } = open(machine);

      panel.receive({ type: "rendererMessage", message: { ping: 1 } });
      await preview.postMessage({ pong: 1 });

      expect(provider.onDidReceiveMessage).toHaveBeenCalledWith({ ping: 1 }, preview);
      expect(lastMessage(panel)).toEqual({ type: "rendererMessage", message: { pong: 1 } });
    });

    it("answers saveFile requests with the saved URI", async () => {
      host.saveFile.mockResolvedValueOnce(Uri.file("/workspace/Gear.stl"));
      const { panel, preview } = open();
      const options = { suggestedName: "Gear.stl", data: "solid" };

      panel.receive({ type: "saveFile", requestId: 7, options });
      await flush();

      expect(host.saveFile).toHaveBeenCalledWith(preview, options);
      expect(lastMessage(panel)).toEqual({
        type: "saveFileResult",
        requestId: 7,
        uri: "file:///workspace/Gear.stl",
        error: undefined,
      });
    });

    it("answers failed or cancelled saveFile requests", async () => {
      const { panel } = open();
      host.saveFile.mockRejectedValueOnce(new Error("disk full"));
      panel.receive({ type: "saveFile", requestId: 1, options: {} });
      await flush();
      expect(lastMessage(panel)).toEqual({
        type: "saveFileResult",
        requestId: 1,
        uri: undefined,
        error: "disk full",
      });

      host.saveFile.mockRejectedValueOnce("nope");
      panel.receive({ type: "saveFile", requestId: 2, options: {} });
      await flush();
      expect(lastMessage(panel)).toMatchObject({ requestId: 2, error: "nope" });

      panel.receive({ type: "saveFile", requestId: 3, options: {} });
      await flush();
      expect(lastMessage(panel)).toMatchObject({ requestId: 3, uri: undefined, error: undefined });
    });

    it("drops saveFile results after dispose", async () => {
      let resolve: (uri: Uri) => void = () => {};
      host.saveFile.mockReturnValueOnce(new Promise((r) => (resolve = r)));
      const { panel, preview } = open();
      panel.receive({ type: "saveFile", requestId: 1, options: {} });
      preview.dispose();
      resolve(Uri.file("/x"));
      await flush();
      expect(panel.webview.postMessage).not.toHaveBeenCalled();
    });
  });

  describe("runAction", () => {
    it("activates the add-on and notifies the webview and the provider", async () => {
      const { panel, preview } = open(machine);
      provider = { onDidRunAction: vi.fn() };

      await preview.runAction("downloadStl");

      expect(machine.extension.activate).toHaveBeenCalled();
      expect(lastMessage(panel)).toEqual({ type: "action", actionId: "downloadStl" });
      expect(provider.onDidRunAction).toHaveBeenCalledWith("downloadStl", preview);
    });

    it("works without a provider and propagates provider errors", async () => {
      const { panel, preview } = open();
      await preview.runAction("a");
      expect(lastMessage(panel)).toEqual({ type: "action", actionId: "a" });

      provider = { onDidRunAction: vi.fn(async () => Promise.reject(new Error("boom"))) };
      await expect(preview.runAction("a")).rejects.toThrow("boom");
    });

    it("does nothing after dispose", async () => {
      const { panel, preview } = open(machine);
      provider = { onDidRunAction: vi.fn() };
      const pending = preview.runAction("a");
      preview.dispose();
      await pending;
      expect(panel.webview.postMessage).not.toHaveBeenCalled();
      expect(provider.onDidRunAction).not.toHaveBeenCalled();
    });
  });

  it("re-renders when the renderer changes", () => {
    const { panel, preview } = open();
    const before = panel.webview.html;

    preview.setRenderer(generic);
    expect(panel.webview.html).toBe(before);

    preview.setRenderer(machine);
    expect(preview.rendererId).toBe("machineblocks.preview");
    expect(panel.webview.html).toContain("machineblocks.machineblocks/media/preview.js");
  });

  it("disposes once and notifies listeners", () => {
    const { panel, preview } = open();
    const disposed = vi.fn();
    preview.onDidDispose(disposed);

    panel.dispose();
    preview.dispose();

    expect(disposed).toHaveBeenCalledTimes(1);
  });
});
