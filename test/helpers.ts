import { vi } from "vitest";
import type { BlockInfo, BlockModel } from "../src/api";

export const BLOCK_URI = "file:///workspace/blocks/org/example/Gear.bml";

export function blockInfo(overrides: Partial<BlockInfo> = {}): BlockInfo {
  return {
    uri: BLOCK_URI,
    version: 1,
    status: "ok",
    fqn: "org.example.Gear",
    baseTypeChain: ["org.machineblocks.bml.MachineBlock", "org.blockml.bml.core.Block"],
    contracts: [],
    abstract: false,
    ...overrides,
  };
}

export function blockModel(overrides: Partial<BlockModel> = {}): BlockModel {
  const info = overrides.info ?? blockInfo({ version: overrides.version ?? 1 });
  return {
    uri: info.uri,
    version: info.version,
    status: info.status,
    info,
    document: { kind: "block", block: { name: "Gear" } } as BlockModel["document"],
    effectiveMembers: [],
    diagnostics: [],
    ...overrides,
  };
}

export function genericManifest() {
  return {
    id: "blockml.generic",
    displayName: "Block Overview",
    baseTypes: ["org.blockml.bml.core.Block"],
    script: "./media/preview/generic.js",
    style: "./media/preview/generic.css",
  };
}

export function machineManifest() {
  return {
    id: "machineblocks.preview",
    displayName: "MachineBlocks 3D",
    baseTypes: ["org.machineblocks.bml.MachineBlock"],
    script: "./media/preview.js",
  };
}

/** Lets pending promise callbacks run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
  }
}

export function fakeModelClient(
  options: { info?: BlockInfo | undefined; model?: BlockModel | undefined; available?: boolean } = {},
) {
  const listeners = new Set<() => void>();
  return {
    isAvailable: vi.fn(async () => options.available ?? true),
    blockInfo: vi.fn(async () => ("info" in options ? options.info : blockInfo())),
    blockModel: vi.fn(async () => ("model" in options ? options.model : blockModel())),
    findTypes: vi.fn(async () => []),
    onDidChangeModel: (listener: () => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    fireModelChanged: () => listeners.forEach((listener) => listener()),
    dispose: vi.fn(),
  };
}
