// @ts-check
// Built-in "Block Overview" renderer. Also the reference implementation for add-on renderers:
// it only uses blockml.preview.registerRenderer and the data/context passed to render().
(function () {
  const KIND_TITLES = {
    property: "Properties",
    aggregation: "Aggregations",
    association: "Associations",
    capability: "Capabilities",
  };

  /**
   * @param {string} tag
   * @param {string} [className]
   * @param {string} [text]
   */
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** @param {string} fqn */
  function shortName(fqn) {
    const index = fqn.lastIndexOf(".");
    return index >= 0 ? fqn.slice(index + 1) : fqn;
  }

  /** @param {any} type */
  function typeLabel(type) {
    if (!type) return "";
    switch (type.kind) {
      case "named": {
        const args = type.typeArguments?.length
          ? `<${type.typeArguments.map(typeLabel).join(", ")}>`
          : "";
        return shortName(type.fqn) + args;
      }
      case "union":
        return type.alternatives.map(typeLabel).join(" | ");
      case "grouped":
        return `(${typeLabel(type.expression)})`;
      case "genericParam":
        return type.name;
      case "self":
        return "Self";
      case "anonymousStruct":
        return `{ ${type.fields.map((/** @type {any} */ f) => f.name).join(", ")} }`;
      default:
        return "";
    }
  }

  /** @param {any} value */
  function valueLabel(value) {
    if (!value) return "";
    switch (value.kind) {
      case "literal":
        return typeof value.value === "string" ? value.value : JSON.stringify(value.value);
      case "expression":
        return "${" + value.raw + "}";
      case "interpolated":
        return value.raw;
      case "address":
        return value.address?.raw ?? "";
      default:
        return "";
    }
  }

  /** @param {any} member */
  function memberType(member) {
    if (member.kind === "property") return member.type ? typeLabel(member.type) : shortName(member.typeFqn);
    if (member.kind === "capability") return shortName(member.typeFqn);
    return typeLabel(member.type);
  }

  /** @param {any} member */
  function memberDetail(member) {
    if (member.kind === "property") {
      return valueLabel(member.value ?? member.values?.[0]?.value);
    }
    if (member.kind === "aggregation" || member.kind === "association") {
      return member.cardinality ?? "";
    }
    return "";
  }

  /**
   * @param {any} data
   * @param {any} context
   */
  function renderOverview(data, context) {
    const block = data.document.block;
    const filePath = data.document.source?.filePath;
    const page = el("div", "blockml-generic");

    const header = el("header");
    const title = el("h1", undefined, block.name);
    if (block.abstract) title.append(el("span", "badge", "abstract"));
    if (block.final) title.append(el("span", "badge", "final"));
    header.append(title, el("div", "fqn", data.info.fqn ?? ""));
    if (block.is) header.append(el("p", "is", block.is));
    page.append(header);

    const chain = data.info.baseTypeChain ?? [];
    if (chain.length > 0) {
      const section = el("section");
      section.append(el("h2", undefined, "Extends"));
      const list = el("div", "chain");
      chain.forEach((/** @type {string} */ fqn) => {
        const chip = el("span", "chip", shortName(fqn));
        chip.title = fqn;
        list.append(chip);
      });
      section.append(list);
      page.append(section);
    }

    if (data.info.contracts?.length) {
      const section = el("section");
      section.append(el("h2", undefined, "Contracts"));
      const list = el("div", "chain");
      data.info.contracts.forEach((/** @type {string} */ fqn) => {
        const chip = el("span", "chip", shortName(fqn));
        chip.title = fqn;
        list.append(chip);
      });
      section.append(list);
      page.append(section);
    }

    const summary = block.summaries?.[0]?.text;
    const documentation = block.documentations?.[0]?.text;
    if (summary || documentation) {
      const section = el("section");
      section.append(el("h2", undefined, "Documentation"));
      if (summary) section.append(el("p", "summary", summary.trim()));
      if (documentation) {
        const details = el("details");
        details.append(el("summary", undefined, "Details"), el("pre", "documentation", documentation.trim()));
        section.append(details);
      }
      page.append(section);
    }

    const members = data.effectiveMembers ?? [];
    for (const [kind, heading] of Object.entries(KIND_TITLES)) {
      const ofKind = members.filter((/** @type {any} */ m) => m.kind === kind);
      if (ofKind.length === 0) continue;
      const section = el("section");
      section.append(el("h2", undefined, `${heading} (${ofKind.length})`));
      const table = el("table");
      for (const member of ofKind) {
        const row = el("tr");
        const local = member.source && member.source.file === filePath;
        if (!local) row.className = "inherited";
        row.append(
          el("td", "name", member.name),
          el("td", "type", memberType(member)),
          el("td", "detail", memberDetail(member)),
          el("td", "origin", local ? "" : "inherited"),
        );
        if (member.source) {
          row.classList.add("navigable");
          row.title = "Show in source";
          row.addEventListener("click", () => context.revealSource(member.source));
        }
        table.append(row);
      }
      section.append(table);
      page.append(section);
    }

    return page;
  }

  // @ts-ignore registered by host.js
  window.blockml.preview.registerRenderer("blockml.generic", {
    /**
     * @param {HTMLElement} container
     * @param {any} data
     * @param {any} context
     */
    render(container, data, context) {
      const scrollTop = document.scrollingElement?.scrollTop ?? 0;
      container.replaceChildren(renderOverview(data, context));
      if (document.scrollingElement) document.scrollingElement.scrollTop = scrollTop;
    },
  });
})();
