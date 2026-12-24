import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "@blockml/parser";

const ROOT = join(__dirname, "..");
const EXTENSION_BML = "blocks/org/blockml/bml/vscode/BlockMlExtension.bml";
const CONTRIB = "org.blockml.bml.vscode.contribution.";

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

interface Instance {
  typeFqn: string;
  memberValues?: Record<string, { value?: unknown }>;
  aggregationCompositions?: { aggregationName: string; composition: { children: Node[] } }[];
}
type Node = { kind: string; instance?: Instance };

function loadExtension() {
  const result = parse(readFileSync(join(ROOT, EXTENSION_BML), "utf8"), { filePath: EXTENSION_BML });
  expect(result.document, "BlockMlExtension.bml parses").toBeTruthy();
  const block = result.document!.block as unknown as {
    members: { kind: string; name: string; value?: { value?: unknown }; composition?: { children: Node[] } }[];
  };
  const member = (name: string) => block.members.find((m) => m.name === name)!;
  const instances = (name: string) =>
    (member(name).composition?.children ?? []).flatMap((node) => (node.instance ? [node.instance] : []));
  return { member, instances };
}

const extension = loadExtension();

function value(instance: Instance, name: string): unknown {
  return instance.memberValues?.[name]?.value;
}

function children(instance: Instance, aggregation: string): Instance[] {
  return (
    instance.aggregationCompositions
      ?.find((a) => a.aggregationName === aggregation)
      ?.composition.children.flatMap((node) => (node.instance ? [node.instance] : [])) ?? []
  );
}

function texts(instances: Instance[]): string[] {
  return instances.map((instance) => String(value(instance, "value")));
}

function contributions(type: string, milestones?: string[]): Instance[] {
  return extension
    .instances("contributions")
    .filter(
      (instance) =>
        instance.typeFqn === CONTRIB + type &&
        value(instance, "enabled") !== false &&
        (!milestones || milestones.includes(String(value(instance, "milestone")))),
    );
}

describe("BlockMlExtension.bml ↔ package.json", () => {
  it("matches extension identity", () => {
    expect(extension.member("publisher").value?.value).toBe(pkg.publisher);
    expect(extension.member("name").value?.value).toBe(pkg.name);
    expect(extension.member("displayName").value?.value).toBe(pkg.displayName);
    expect(extension.member("main").value?.value).toBe(pkg.main);
    expect(extension.member("license").value?.value).toBe(pkg.license);
  });

  it("matches activation events", () => {
    expect(texts(extension.instances("activationEvents"))).toEqual(pkg.activationEvents);
  });

  it("matches settings", () => {
    const [configuration] = contributions("ConfigurationContribution");
    const settings = children(configuration!, "settings").map((setting) => ({
      key: value(setting, "key"),
      description: value(setting, "description"),
    }));
    const properties = pkg.contributes.configuration.properties as Record<string, { description: string }>;
    expect(settings.map((s) => s.key)).toEqual(Object.keys(properties));
    for (const setting of settings) {
      expect(properties[String(setting.key)]!.description, String(setting.key)).toBe(setting.description);
    }
  });

  it("matches commands", () => {
    const commands = contributions("CommandContribution").map((command) => ({
      command: value(command, "commandId"),
      title: value(command, "title"),
      category: value(command, "category"),
      ...(value(command, "icon") ? { icon: value(command, "icon") } : {}),
    }));
    expect(pkg.contributes.commands).toEqual(commands);
  });

  it("matches menus", () => {
    const menus: Record<string, unknown[]> = {};
    for (const menu of contributions("MenuContribution")) {
      const entries = (menus[String(value(menu, "menuId"))] ??= []);
      entries.push({
        command: value(menu, "commandId"),
        ...(value(menu, "when") ? { when: value(menu, "when") } : {}),
        ...(value(menu, "group") ? { group: value(menu, "group") } : {}),
      });
    }
    expect(pkg.contributes.menus).toEqual(menus);
  });

  it("matches keybindings", () => {
    const keybindings = contributions("KeybindingContribution").map((binding) => ({
      command: value(binding, "commandId"),
      key: value(binding, "key"),
      ...(value(binding, "mac") ? { mac: value(binding, "mac") } : {}),
      ...(value(binding, "when") ? { when: value(binding, "when") } : {}),
    }));
    expect(pkg.contributes.keybindings).toEqual(keybindings);
  });

  it("matches built-in preview renderers", () => {
    const [preview] = contributions("PreviewContribution");
    const extensionPoint = String(value(preview!, "extensionPointKey"));
    const renderers = children(preview!, "renderers").map((renderer) => ({
      id: value(renderer, "rendererId"),
      displayName: value(renderer, "displayName"),
      baseTypes: texts(children(renderer, "baseTypes")),
      ...(children(renderer, "excludeTypes").length > 0
        ? { excludeTypes: texts(children(renderer, "excludeTypes")) }
        : {}),
      script: value(renderer, "script"),
      ...(value(renderer, "style") ? { style: value(renderer, "style") } : {}),
      ...(children(renderer, "actions").length > 0
        ? {
            actions: children(renderer, "actions").map((action) => ({
              id: value(action, "actionId"),
              title: value(action, "title"),
              ...(value(action, "icon") ? { icon: value(action, "icon") } : {}),
            })),
          }
        : {}),
    }));
    expect(pkg.contributes[extensionPoint]).toEqual(renderers);
    expect(pkg.activationEvents).toContain(`onWebviewPanel:${value(preview!, "viewType")}`);
  });

  it("ships every file referenced by preview renderers", () => {
    for (const renderer of pkg.contributes.blockmlPreviews) {
      for (const file of [renderer.script, renderer.style].filter(Boolean)) {
        expect(existsSync(join(ROOT, file)), file).toBe(true);
      }
    }
  });

  it("only references contributed commands from menus and keybindings", () => {
    const ids = new Set(pkg.contributes.commands.map((c: { command: string }) => c.command));
    const used = [
      ...Object.values(pkg.contributes.menus as Record<string, { command: string }[]>).flat(),
      ...pkg.contributes.keybindings,
    ].map((entry: { command: string }) => entry.command);
    expect(used.filter((id) => !ids.has(id))).toEqual([]);
  });
});
