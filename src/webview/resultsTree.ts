import { getFormatCapabilities } from "../capabilities";
import { isRemoteDbFormat } from "../shared/formats";
import type { FoldableGroup } from "../shared/treeFold";
import type {
  DataFormat,
  MatchEvent,
  WebviewToHostMessage,
} from "../shared/types";
import { isZipfsQueryableArchive } from "../sqlGenerator";
import { fileResultKey } from "../viewerProtocol";
import {
  appendHighlightedText,
  basename,
  dirnameLabel,
  el,
  formatColumnLabel,
  shortPath,
} from "./dom";
import type { PopoutsController } from "./popouts";
import type { WebviewState } from "./state";

export interface ResultsTreeController {
  collectFoldableGroups(): FoldableGroup[];
  renderAllFileGroups(): void;
  renderResultsEmptyHint(): void;
  renderNoMatches(): void;
  renderWarnings(): void;
  renderOrUpdateFileGroup(groupKey: string, forceRebuild?: boolean): void;
  renderMatchRow(match: MatchEvent, groupFormat: DataFormat): HTMLElement;
}

export function createResultsTreeController(deps: {
  state: WebviewState;
  resultsEl: HTMLElement;
  warningsBox: HTMLElement;
  filtersPanel: HTMLElement;
  filterToggleBtn: HTMLButtonElement;
  maxMatchesInput: HTMLInputElement;
  popouts: PopoutsController;
  postMessage: (msg: WebviewToHostMessage) => void;
  onRenderStatus: () => void;
  onRerunWithCompressedArchives: () => void;
}): ResultsTreeController {
  const {
    state,
    resultsEl,
    warningsBox,
    filtersPanel,
    filterToggleBtn,
    maxMatchesInput,
    popouts,
    postMessage,
    onRenderStatus,
    onRerunWithCompressedArchives,
  } = deps;

  function collectFoldableGroups(): FoldableGroup[] {
    const out: FoldableGroup[] = [];
    for (const filePath of state.fileOrder) {
      const group = state.files.get(filePath);
      if (!group || group.matches.length === 0) continue;
      const tableSet = new Set<string>();
      for (const m of group.matches) {
        if (m.kind !== "table" && m.table !== null && m.table !== "") {
          tableSet.add(m.table);
        }
      }
      out.push({
        get collapsed() {
          return group.collapsed;
        },
        set collapsed(v: boolean) {
          group.collapsed = v;
        },
        collapsedTables: group.collapsedTables,
        tableNames: [...tableSet],
      });
    }
    return out;
  }

  function renderAllFileGroups(): void {
    for (const filePath of state.fileOrder) {
      renderOrUpdateFileGroup(filePath);
    }
    onRenderStatus();
  }

  function renderResultsEmptyHint(): void {
    const hint =
      state.mode === "where"
        ? "Matches typed values (integers, floats, booleans, strings) across columns matching the glob. Skips files without matching columns via schema headers."
        : "Searches structured data schemas, metadata, and text columns simultaneously. Supports full regex.";
    resultsEl.replaceChildren(el("div", "empty-hint", hint));
  }

  function renderNoMatches(): void {
    resultsEl.replaceChildren(el("div", "empty-hint", "No results found."));
  }

  function renderWarnings(): void {
    if (state.warnings.length === 0) {
      warningsBox.classList.add("hidden");
      return;
    }
    warningsBox.classList.remove("hidden");
    warningsBox.replaceChildren();

    const compressedSkippedCount = state.warnings.filter(
      (w) => w.code === "compressed_archive_skipped"
    ).length;
    const encryptedCount = state.warnings.filter(
      (w) => w.code === "encrypted"
    ).length;

    const headerRow = el("div", "warnings-header-row");
    const header = document.createElement("button");
    header.type = "button";
    header.className = "warnings-header";
    header.textContent = `${state.warningsExpanded ? "▾" : "▸"} ${state.warnings.length} warning${state.warnings.length === 1 ? "" : "s"}`;
    header.addEventListener("click", () => {
      state.warningsExpanded = !state.warningsExpanded;
      renderWarnings();
    });
    headerRow.appendChild(header);

    if (compressedSkippedCount > 0 && !state.searchZip) {
      const rerunBtn = document.createElement("button");
      rerunBtn.type = "button";
      rerunBtn.className = "warning-action-btn";
      rerunBtn.textContent = "Re-run with -z";
      rerunBtn.title = `Enable compressed archive search (-z) for ${compressedSkippedCount} skipped archive${compressedSkippedCount === 1 ? "" : "s"}`;
      rerunBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        onRerunWithCompressedArchives();
      });
      headerRow.appendChild(rerunBtn);
    } else if (encryptedCount > 0 && compressedSkippedCount === 0) {
      headerRow.appendChild(
        el("span", "warning-hint-badge", "encrypted (--password in CLI)")
      );
    }

    warningsBox.appendChild(headerRow);

    if (state.warningsExpanded) {
      const list = el("div", "warnings-list");
      for (const w of state.warnings) {
        const item = el("div", "warning-item");
        const labelPath = w.archive_path?.length
          ? `${shortPath(w.path)}!/${w.archive_path.join("!/")}`
          : shortPath(w.path);
        const fullPath = fileResultKey(w.path, w.archive_path);
        const textSpan = el(
          "span",
          "warning-item-text",
          `${labelPath}: ${w.message}`
        );
        textSpan.title = `${fullPath}: ${w.message}`;
        item.appendChild(textSpan);

        if (w.code === "compressed_archive_skipped" && !state.searchZip) {
          const inlineBtn = document.createElement("button");
          inlineBtn.type = "button";
          inlineBtn.className = "warning-action-btn";
          inlineBtn.textContent = "Re-run with -z";
          inlineBtn.addEventListener("click", () => {
            onRerunWithCompressedArchives();
          });
          item.appendChild(inlineBtn);
        } else if (w.code === "encrypted") {
          item.appendChild(
            el("span", "warning-hint-badge", "encrypted · pass --password in CLI")
          );
        } else if (w.code === "permission_denied") {
          item.appendChild(
            el("span", "warning-hint-badge", "permission denied")
          );
        } else if (w.code === "unsupported_format") {
          item.appendChild(
            el("span", "warning-hint-badge", "unsupported format")
          );
        } else if (w.code === "excluded_by_filter") {
          item.appendChild(
            el("span", "warning-hint-badge", "filtered out")
          );
        }
        list.appendChild(item);
      }
      warningsBox.appendChild(list);
    }
  }

  function renderOrUpdateFileGroup(
    groupKey: string,
    forceRebuild = false
  ): void {
    const group = state.files.get(groupKey);
    if (!group || group.matches.length === 0) return;

    // Clear empty-hint placeholder if present
    if (resultsEl.firstElementChild?.classList.contains("empty-hint")) {
      resultsEl.replaceChildren();
    }

    let container = group.containerEl;
    if (!container) {
      container = el("div", "file-group");
      container.dataset.file = groupKey;
      group.containerEl = container;
      resultsEl.appendChild(container);
    }

    const hasTableGrouping = group.matches.some((m) => m.table !== null);

    // Fast incremental append path for streaming flat-file matches
    if (
      !forceRebuild &&
      !group.collapsed &&
      group.matchListEl &&
      !hasTableGrouping &&
      !group.renderedTableGrouped &&
      group.truncated === group.renderedTruncated &&
      state.openSqlPopoutKey !== groupKey &&
      group.matches.length > group.renderedCount
    ) {
      const frag = document.createDocumentFragment();
      for (let i = group.renderedCount; i < group.matches.length; i++) {
        frag.appendChild(renderMatchRow(group.matches[i], group.format));
      }
      group.matchListEl.appendChild(frag);
      group.renderedCount = group.matches.length;
      if (group.countBadgeEl) {
        group.countBadgeEl.textContent = group.truncated
          ? `${group.matches.length}+`
          : String(group.matches.length);
      }
      return;
    }

    container.replaceChildren();

    const caps = getFormatCapabilities(group.format);
    const isArchive = Boolean(group.archivePath?.length);
    const canGenerateArchiveSql =
      isArchive &&
      isZipfsQueryableArchive(group.path, group.format, group.archivePath);
    const hasQueryableMatches = group.matches.some((m) => m.kind !== "metadata");
    const hasValueMatches = group.matches.some((m) => m.kind === "value");

    const headerRow = el("div", "file-header-row");

    const header = document.createElement("button");
    header.type = "button";
    header.className = "file-header";
    header.title = groupKey;
    header.setAttribute("aria-expanded", String(!group.collapsed));

    let displayName = group.displayName ?? basename(group.path);
    let displayDetail = group.displayDetail ?? dirnameLabel(group.path);
    if (isArchive) {
      const memberJoined = group.archivePath!.join("!/");
      displayName = basename(memberJoined);
      const memberDir = dirnameLabel(memberJoined);
      displayDetail = memberDir
        ? `${basename(group.path)}!/${memberDir}`
        : `${basename(group.path)}!/`;
    }

    const chevron = el("span", "chevron", group.collapsed ? "▸" : "▾");
    const nameEl = el("span", "file-name", displayName);
    const dirEl = el("span", "file-dir", displayDetail);
    header.append(chevron, nameEl, dirEl);
    header.addEventListener("click", () => {
      group.collapsed = !group.collapsed;
      renderOrUpdateFileGroup(groupKey, true);
      onRenderStatus();
    });

    let actions: HTMLElement;
    if (!hasTableGrouping && caps.duckdbQueryable && hasQueryableMatches) {
      if (isArchive && !canGenerateArchiveSql) {
        actions = el("div", "file-actions");
        actions.appendChild(
          popouts.buildOpenMatchesButton(
            group,
            null,
            group.matches,
            "Open archive member in data viewer"
          )
        );
      } else {
        actions = popouts.buildSqlAndOpenActions(
          group,
          groupKey,
          null,
          group.matches,
          groupKey
        );
      }
    } else {
      actions = el("div", "file-actions");
      if (caps.duckdbQueryable) {
        const firstTable =
          group.matches.find((m) => m.table !== null)?.table ?? null;
        const firstTableMatches = firstTable
          ? group.matches.filter((m) => m.table === firstTable)
          : group.matches;
        actions.appendChild(
          popouts.buildOpenMatchesButton(
            group,
            firstTable,
            firstTableMatches,
            "Open database in data viewer"
          )
        );
      }
    }

    const formatBadge = el("span", "format-badge", caps.label);
    const countBadge = el(
      "span",
      "count-badge",
      group.truncated ? `${group.matches.length}+` : String(group.matches.length)
    );
    if (group.truncated) {
      countBadge.title = `Results capped at ${state.maxMatchesPerFile} matches for this file — increase maxMatchesPerFile in filters (⋯) to see more.`;
    }
    group.countBadgeEl = countBadge;

    headerRow.append(header, actions, formatBadge, countBadge);
    container.appendChild(headerRow);

    if (
      (!isArchive || canGenerateArchiveSql) &&
      !hasTableGrouping &&
      state.openSqlPopoutKey === groupKey
    ) {
      container.appendChild(
        popouts.renderSqlPopout(
          group.path,
          group.archivePath,
          group.format,
          null,
          group.matches,
          group.truncated,
          hasValueMatches
        )
      );
    }

    group.renderedCount = group.matches.length;
    group.renderedTruncated = group.truncated;
    group.renderedTableGrouped = hasTableGrouping;

    if (group.collapsed) {
      group.matchListEl = null;
      return;
    }

    if (!hasTableGrouping) {
      const list = el("div", "match-list");
      const frag = document.createDocumentFragment();
      for (const match of group.matches) {
        frag.appendChild(renderMatchRow(match, group.format));
      }
      list.appendChild(frag);
      group.matchListEl = list;
      container.appendChild(list);
    } else {
      group.matchListEl = null;
      const byTable = new Map<string, MatchEvent[]>();
      for (const match of group.matches) {
        const key = match.table ?? "";
        let arr = byTable.get(key);
        if (!arr) {
          arr = [];
          byTable.set(key, arr);
        }
        arr.push(match);
      }

      const isBrowseAll =
        state.scope === "schema" &&
        ["", ".", ".*"].includes(state.pattern.trim());

      for (const [tableName, tableMatches] of byTable.entries()) {
        const tableGroup = el("div", "table-group");
        const tableMatch = tableMatches.find(
          (m): m is Extract<MatchEvent, { kind: "table" }> => m.kind === "table"
        );
        const childMatches = tableMatches.filter((m) => m.kind !== "table");
        const hasChildren = childMatches.length > 0;
        const isTableCollapsed =
          tableName !== "" && hasChildren && group.collapsedTables.has(tableName);

        if (tableName !== "") {
          const objLabel = tableMatch?.object_type === "sheet" ? "sheet" : "table";
          const tableHeader = el("div", "table-header-row");
          const tableBtn = document.createElement("button");
          tableBtn.type = "button";
          tableBtn.className = "table-header";
          const tableNameEl = el("span", "table-name");
          tableNameEl.appendChild(document.createTextNode(`${objLabel}: `));
          appendHighlightedText(
            tableNameEl,
            tableName,
            isBrowseAll ? [] : (tableMatch?.spans ?? []),
            false
          );
          tableBtn.append(
            el("span", "chevron", hasChildren ? (isTableCollapsed ? "▸" : "▾") : "•"),
            tableNameEl
          );

          if (hasChildren) {
            tableBtn.title = `Toggle ${objLabel} ${tableName}`;
            tableBtn.setAttribute("aria-expanded", String(!isTableCollapsed));
            tableBtn.addEventListener("click", () => {
              if (group.collapsedTables.has(tableName)) {
                group.collapsedTables.delete(tableName);
              } else {
                group.collapsedTables.add(tableName);
              }
              renderOrUpdateFileGroup(groupKey, true);
              onRenderStatus();
            });
          } else {
            tableBtn.title = `Open ${objLabel} ${tableName}`;
            tableBtn.addEventListener("click", () => {
              postMessage({
                type: "openResult",
                target: {
                  path: group.path,
                  ...(isArchive ? { archivePath: group.archivePath } : {}),
                  format: group.format,
                  kind: "table",
                  table: tableName,
                  pattern: state.pattern,
                  useRegex: state.useRegex,
                  matchCase: state.matchCase,
                },
              });
            });
          }
          tableHeader.appendChild(tableBtn);

          const tableHasQueryable = tableMatches.some((m) => m.kind !== "metadata");
          const tableHasValues = tableMatches.some((m) => m.kind === "value");
          const popKey = `${groupKey}::${tableName}`;

          if (caps.duckdbQueryable && tableHasQueryable) {
            if (isArchive && !canGenerateArchiveSql) {
              const tActions = el("div", "file-actions");
              tActions.appendChild(
                popouts.buildOpenMatchesButton(
                  group,
                  tableName,
                  tableMatches,
                  `Open matched rows in ${tableName}`
                )
              );
              tableHeader.appendChild(tActions);
            } else {
              tableHeader.appendChild(
                popouts.buildSqlAndOpenActions(
                  group,
                  groupKey,
                  tableName,
                  tableMatches,
                  popKey
                )
              );
            }
          }

          tableHeader.appendChild(
            hasChildren
              ? el("span", "count-badge", String(childMatches.length))
              : el("span", "format-badge", objLabel)
          );
          tableGroup.appendChild(tableHeader);

          if (
            (!isArchive || canGenerateArchiveSql) &&
            state.openSqlPopoutKey === popKey
          ) {
            tableGroup.appendChild(
              popouts.renderSqlPopout(
                group.path,
                group.archivePath,
                group.format,
                tableName,
                tableMatches,
                group.truncated,
                tableHasValues
              )
            );
          }
        }

        if (hasChildren && !isTableCollapsed) {
          const list = el("div", "match-list");
          for (const match of childMatches) {
            list.appendChild(renderMatchRow(match, group.format));
          }
          tableGroup.appendChild(list);
        }
        container.appendChild(tableGroup);
      }
    }

    if (group.truncated) {
      const footer = el("div", "truncation-footer");
      footer.appendChild(
        document.createTextNode(
          `Capped at ${state.maxMatchesPerFile} matches — narrow your search or `
        )
      );
      const adjustBtn = document.createElement("button");
      adjustBtn.type = "button";
      adjustBtn.className = "truncation-footer-btn";
      adjustBtn.textContent = "adjust limit";
      adjustBtn.title = "Open Filters to adjust maxMatchesPerFile (-m)";
      adjustBtn.addEventListener("click", () => {
        if (!state.filtersExpanded) {
          state.filtersExpanded = true;
          filtersPanel.classList.remove("hidden");
          filterToggleBtn.classList.add("active");
        }
        maxMatchesInput.focus();
        maxMatchesInput.select();
      });
      footer.append(adjustBtn, document.createTextNode("."));
      container.appendChild(footer);
    }
  }

  function renderMatchRow(
    match: MatchEvent,
    groupFormat: DataFormat
  ): HTMLElement {
    const item = el("div", "match-item");
    const rowBtn = document.createElement("button");
    rowBtn.type = "button";
    rowBtn.className = "match-row";

    const caps = getFormatCapabilities(groupFormat);
    const isArchive = Boolean(match.archive_path?.length);
    const archiveField = isArchive ? { archivePath: match.archive_path } : {};

    if (match.kind === "table") {
      const objLabel = match.object_type === "sheet" ? "sheet" : "table";
      const badge = el("span", "kind-badge schema", objLabel);
      const tblEl = el("span", "col-name");
      const isBrowseAll =
        state.scope === "schema" &&
        ["", ".", ".*"].includes(state.pattern.trim());
      appendHighlightedText(
        tblEl,
        match.table ?? "",
        isBrowseAll ? [] : match.spans,
        false
      );
      rowBtn.append(badge, tblEl);
      rowBtn.title = `Open ${objLabel} ${match.table ?? ""}`;
      rowBtn.addEventListener("click", () => {
        postMessage({
          type: "openResult",
          target: {
            path: match.path,
            ...archiveField,
            format: groupFormat,
            kind: "table",
            table: match.table,
            pattern: state.pattern,
            useRegex: state.useRegex,
            matchCase: state.matchCase,
          },
        });
      });
    } else if (match.kind === "schema") {
      const colLabel = formatColumnLabel(match.column, match.field_path);
      const badge = el("span", "kind-badge schema", "schema");
      const colEl = el("span", "col-name");
      const isBrowseAll =
        state.scope === "schema" &&
        ["", ".", ".*"].includes(state.pattern.trim());
      appendHighlightedText(
        colEl,
        colLabel,
        isBrowseAll ? [] : match.spans,
        false
      );
      const typeEl = el("span", "col-type", `(${match.data_type})`);
      rowBtn.append(badge, colEl, typeEl);
      rowBtn.title = `Open schema column ${colLabel}`;
      rowBtn.addEventListener("click", () => {
        postMessage({
          type: "openResult",
          target: {
            path: match.path,
            ...archiveField,
            format: groupFormat,
            kind: "schema",
            table: match.table,
            column: match.column,
            fieldPath: match.field_path,
            pattern: state.pattern,
            useRegex: state.useRegex,
            matchCase: state.matchCase,
          },
        });
      });
    } else if (match.kind === "metadata") {
      const badge = el("span", "kind-badge meta", "meta");
      const keyEl = el("span", "col-name");
      appendHighlightedText(keyEl, match.key, match.key_spans ?? [], false);
      const sepEl = el("span", "row-loc", ":");
      const valEl = el("span", "val-snippet");
      appendHighlightedText(valEl, match.value, match.spans, true);
      rowBtn.append(badge, keyEl, sepEl, valEl);
      rowBtn.title = `Metadata ${match.key}: ${match.value}`;
      rowBtn.addEventListener("click", () => {
        postMessage({
          type: "openResult",
          target: {
            path: match.path,
            ...archiveField,
            format: groupFormat,
            kind: "metadata",
            table: match.table,
            pattern: state.pattern,
            useRegex: state.useRegex,
            matchCase: state.matchCase,
          },
        });
      });
    } else {
      const colLabel = formatColumnLabel(match.column, match.field_path);
      const isRemote = isRemoteDbFormat(groupFormat);
      const colBadge = el("span", "col-badge", colLabel);
      const valEl = el("span", "val-snippet");
      appendHighlightedText(valEl, match.value, match.spans, true);
      if (isRemote) {
        rowBtn.append(colBadge, valEl);
        rowBtn.title = `Column ${colLabel}: ${match.value}`;
      } else {
        const locEl = el("span", "row-loc", `${match.row}:`);
        rowBtn.append(locEl, colBadge, valEl);
        rowBtn.title = `Row ${match.row}, Column ${colLabel}: ${match.value}`;
      }
      rowBtn.addEventListener("click", () => {
        postMessage({
          type: "openResult",
          target: {
            path: match.path,
            ...archiveField,
            format: groupFormat,
            kind: "value",
            table: match.table,
            row: isRemote ? undefined : match.row,
            column: match.column,
            fieldPath: match.field_path,
            value: match.value,
            where: isRemote
              ? {
                  column: match.column,
                  value: match.value,
                  matchCase: state.matchCase,
                }
              : undefined,
            pattern: state.pattern,
            useRegex: state.useRegex,
            matchCase: state.matchCase,
          },
        });
      });
    }

    item.appendChild(rowBtn);

    const canGenerateRowSql =
      !isArchive ||
      isZipfsQueryableArchive(match.path, groupFormat, match.archive_path);
    if (caps.duckdbQueryable && match.kind !== "metadata" && canGenerateRowSql) {
      const sqlBtn = document.createElement("button");
      sqlBtn.type = "button";
      sqlBtn.className = "row-action-btn";
      sqlBtn.textContent = "SQL";
      sqlBtn.title = "Copy DuckDB SQL query for this match";
      sqlBtn.addEventListener("click", () => {
        postMessage({
          type: "copySql",
          scope: "match",
          path: match.path,
          ...archiveField,
          format: groupFormat,
          table: match.table,
          matches: [match],
          truncated: false,
          mode: "exact",
          pattern: state.pattern,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
        });
      });
      item.appendChild(sqlBtn);
    } else {
      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "row-action-btn";
      copyBtn.textContent = "Copy";
      copyBtn.title =
        match.kind === "metadata"
          ? "Copy metadata entry"
          : match.kind === "table"
            ? "Copy table name"
            : match.kind === "schema"
              ? "Copy column name"
              : "Copy matched value";
      copyBtn.addEventListener("click", () => {
        const text =
          match.kind === "metadata"
            ? `${match.key}: ${match.value}`
            : match.kind === "table"
              ? (match.table ?? "")
              : match.kind === "schema"
                ? formatColumnLabel(match.column, match.field_path)
                : match.value;
        postMessage({
          type: "copyText",
          text,
          label:
            match.kind === "metadata"
              ? "metadata"
              : match.kind === "value"
                ? "value"
                : match.kind,
        });
      });
      item.appendChild(copyBtn);
    }

    return item;
  }

  return {
    collectFoldableGroups,
    renderAllFileGroups,
    renderResultsEmptyHint,
    renderNoMatches,
    renderWarnings,
    renderOrUpdateFileGroup,
    renderMatchRow,
  };
}
