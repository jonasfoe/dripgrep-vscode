export interface FoldableGroup {
  collapsed: boolean;
  collapsedTables: Set<string>;
  tableNames: readonly string[];
}

export interface TreeFoldCapabilities {
  canCollapse: boolean;
  canExpand: boolean;
  nextCollapseTarget: "tables" | "sources" | null;
  nextExpandTarget: "sources" | "tables" | null;
}

/**
 * Inspect the current collapse/expand state across source groups (`File` -> `Table` -> `Matches`).
 */
export function getTreeFoldCapabilities(
  groups: readonly FoldableGroup[]
): TreeFoldCapabilities {
  let hasExpandedTable = false;
  let hasExpandedSource = false;
  let hasCollapsedSource = false;
  let hasCollapsedTable = false;

  for (const g of groups) {
    if (g.collapsed) {
      hasCollapsedSource = true;
    } else {
      hasExpandedSource = true;
      if (g.tableNames.some((t) => !g.collapsedTables.has(t))) {
        hasExpandedTable = true;
      }
    }
    if (g.tableNames.some((t) => g.collapsedTables.has(t))) {
      hasCollapsedTable = true;
    }
  }

  const nextCollapseTarget: "tables" | "sources" | null = hasExpandedTable
    ? "tables"
    : hasExpandedSource
      ? "sources"
      : null;

  const nextExpandTarget: "sources" | "tables" | null = hasCollapsedSource
    ? "sources"
    : hasCollapsedTable
      ? "tables"
      : null;

  return {
    canCollapse: nextCollapseTarget !== null,
    canExpand: nextExpandTarget !== null,
    nextCollapseTarget,
    nextExpandTarget,
  };
}

/**
 * Collapse one tree layer: tables first (leaving source headers open), then all sources.
 */
export function collapseOneLayer(
  groups: readonly FoldableGroup[]
): "tables" | "sources" | "none" {
  const { nextCollapseTarget } = getTreeFoldCapabilities(groups);
  if (nextCollapseTarget === "tables") {
    for (const g of groups) {
      for (const t of g.tableNames) {
        g.collapsedTables.add(t);
      }
    }
    return "tables";
  }
  if (nextCollapseTarget === "sources") {
    for (const g of groups) {
      g.collapsed = true;
    }
    return "sources";
  }
  return "none";
}

/**
 * Expand one tree layer: sources first (preserving collapsed tables), then all tables.
 */
export function expandOneLayer(
  groups: readonly FoldableGroup[]
): "sources" | "tables" | "none" {
  const { nextExpandTarget } = getTreeFoldCapabilities(groups);
  if (nextExpandTarget === "sources") {
    for (const g of groups) {
      g.collapsed = false;
    }
    return "sources";
  }
  if (nextExpandTarget === "tables") {
    for (const g of groups) {
      g.collapsedTables.clear();
    }
    return "tables";
  }
  return "none";
}
