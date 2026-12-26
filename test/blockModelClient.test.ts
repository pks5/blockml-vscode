import { describe, expect, it, vi } from "vitest";
import { Uri } from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";
import { BlockModelClient } from "../src/preview/blockModelClient";
import { BLOCK_URI, blockInfo, blockModel } from "./helpers";

function fakeLanguageClient(
  experimental: unknown = { blockml: { blockInfo: 1, blockModel: 1 } },
) {
  const notifications = new Map<string, () => void>();
  const client = {
    initializeResult: { capabilities: { experimental } },
    code2ProtocolConverter: { asUri: (uri: Uri) => uri.toString() },
    sendRequest: vi.fn(async (method: string) =>
      method === "blockml/blockInfo" ? blockInfo() : blockModel(),
    ),
    onNotification: vi.fn((method: string, handler: () => void) => {
      notifications.set(method, handler);
    }),
    error: vi.fn(),
    notify: (method: string) => notifications.get(method)?.(),
  };
  return client;
}

function modelClientFor(client: ReturnType<typeof fakeLanguageClient> | undefined) {
  return new BlockModelClient(Promise.resolve(client as unknown as LanguageClient | undefined));
}

describe("BlockModelClient", () => {
  const uri = Uri.parse(BLOCK_URI);

  it("sends blockInfo and blockModel requests with the document uri", async () => {
    const client = fakeLanguageClient();
    const modelClient = modelClientFor(client);

    expect(await modelClient.isAvailable()).toBe(true);
    expect(await modelClient.blockInfo(uri)).toEqual(blockInfo());
    expect(await modelClient.blockModel(uri)).toEqual(blockModel());
    expect(client.sendRequest).toHaveBeenNthCalledWith(1, "blockml/blockInfo", {
      textDocument: { uri: BLOCK_URI },
    });
    expect(client.sendRequest).toHaveBeenNthCalledWith(2, "blockml/blockModel", {
      textDocument: { uri: BLOCK_URI },
      includeEffectiveMembers: true,
    });
  });

  it("asks for type descriptions only when requested", async () => {
    const client = fakeLanguageClient({ blockml: { blockInfo: 1, blockModel: 2 } });
    const modelClient = modelClientFor(client);

    await modelClient.blockModel(uri, { includeTypeDescriptions: true });
    await modelClient.blockModel(uri, { includeTypeDescriptions: false });

    expect(client.sendRequest).toHaveBeenNthCalledWith(1, "blockml/blockModel", {
      textDocument: { uri: BLOCK_URI },
      includeEffectiveMembers: true,
      includeTypeDescriptions: true,
    });
    expect(client.sendRequest).toHaveBeenNthCalledWith(2, "blockml/blockModel", {
      textDocument: { uri: BLOCK_URI },
      includeEffectiveMembers: true,
    });
  });

  it("fires onDidChangeModel on blockml/modelChanged", async () => {
    const client = fakeLanguageClient();
    const modelClient = modelClientFor(client);
    const changed = vi.fn();
    modelClient.onDidChangeModel(changed);
    await modelClient.isAvailable();

    client.notify("blockml/modelChanged");

    expect(changed).toHaveBeenCalledTimes(1);
    modelClient.dispose();
  });

  it.each([
    ["no language server", undefined],
    ["a server without experimental capabilities", fakeLanguageClient(null)],
    ["a server without the blockml capability", fakeLanguageClient({ other: {} })],
    ["a server with only blockInfo", fakeLanguageClient({ blockml: { blockInfo: 1 } })],
  ])("is unavailable with %s", async (_label, client) => {
    const modelClient = modelClientFor(client);
    expect(await modelClient.isAvailable()).toBe(false);
    expect(await modelClient.blockInfo(uri)).toBeUndefined();
    expect(await modelClient.blockModel(uri)).toBeUndefined();
    if (client) {
      expect(client.sendRequest).not.toHaveBeenCalled();
    }
  });

  it("is unavailable when the language server fails to start", async () => {
    const modelClient = new BlockModelClient(Promise.reject(new Error("spawn failed")));
    expect(await modelClient.isAvailable()).toBe(false);
  });

  it("logs failed requests and returns undefined", async () => {
    const client = fakeLanguageClient();
    client.sendRequest.mockRejectedValueOnce(new Error("boom"));
    const modelClient = modelClientFor(client);

    expect(await modelClient.blockInfo(uri)).toBeUndefined();
    expect(client.error).toHaveBeenCalledWith(
      `blockml/blockInfo failed for ${BLOCK_URI}`,
      expect.any(Error),
      false,
    );
  });
});
