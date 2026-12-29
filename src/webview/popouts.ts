import { isRemoteDbFormat } from "../shared/formats";
import type {
  DataFormat,
  MatchEvent,
  WebviewToHostMessage,
} from "../shared/types";
import { el } from "./dom";
import {
  getEnabledDbConnections,
  isUsingDefaultFormats,
  type FileResultGroup,
  type WebviewState,
} from "./state";

export interface PopoutsController {
  updateFormatsButton(): void;
  closeFormatsPopout(restoreFocus?: boolean): void;
  renderFormatsPopout(): void;
  closeSqlPopout(restoreFocus?: boolean): void;
  renderSqlPopout(
    filePath: string,
    archivePath: string[] | undefined,
    format: DataFormat,
    table: string | null,
    matches: MatchEvent[],
    truncated: boolean,
    hasValueMatches: boolean
  ): HTMLElement;
  buildOpenMatchesButton(
    group: FileResultGroup,
    table: string | null,
    matches: MatchEvent[],
    title: string
  ): HTMLButtonElement;
  buildSqlAndOpenActions(
    group: FileResultGroup,
    groupKey: string,
    table: string | null,
    matches: MatchEvent[],
    popoutKey: string
  ): HTMLElement;
}

export function createPopoutsController(deps: {
  state: WebviewState;
  formatsBtn: HTMLButtonElement;
  formatsPopout: HTMLElement;
  resultsEl: HTMLElement;
  postMessage: (msg: WebviewToHostMessage) => void;
  onUpdateScopeButtons: () => void;
  onRenderDbModeHint: () => void;
  onTriggerSearchImmediate: () => void;
  onRenderOrUpdateFileGroup: (groupKey: string, forceRebuild?: boolean) => void;
}): PopoutsController {
  const {
    state,
    formatsBtn,
    formatsPopout,
    resultsEl,
    postMessage,
    onUpdateScopeButtons,
    onRenderDbModeHint,
    onTriggerSearchImmediate,
    onRenderOrUpdateFileGroup,
  } = deps;

  function updateFormatsButton(): void {
    const enabledCount = state.formats.filter(
      (f) => !state.excludedFormats.has(f.id)
    ).length;
    const enabledDbCount = getEnabledDbConnections(state).length;
    const isDefault = isUsingDefaultFormats(state);
    const dbSuffix = enabledDbCount > 0 ? ` + ${enabledDbCount} DB` : "";

    formatsBtn.textContent = isDefault
      ? `Formats${dbSuffix} ▾`
      : `Formats: ${enabledCount}/${state.formats.length}${state.noText ? " · binary" : ""}${dbSuffix} ▾`;
    formatsBtn.classList.toggle(
      "active",
      !isDefault || enabledDbCount > 0 || state.formatsPopoutOpen
    );
    formatsBtn.setAttribute("aria-expanded", String(state.formatsPopoutOpen));
    onUpdateScopeButtons();
  }

  function closeFormatsPopout(restoreFocus = false): void {
    if (!state.formatsPopoutOpen) return;
    state.formatsPopoutOpen = false;
    formatsPopout.classList.add("hidden");
    updateFormatsButton();
    if (restoreFocus) {
      formatsBtn.focus();
    }
  }

  function renderFormatsPopout(): void {
    formatsPopout.replaceChildren();

    const header = el("div", "formats-popout-header");
    header.appendChild(el("span", "formats-popout-title", "Data formats"));

    const quick = el("div", "formats-quick-actions");
    const defaultsLink = document.createElement("button");
    defaultsLink.type = "button";
    defaultsLink.className = "formats-link-btn";
    defaultsLink.textContent = "Defaults";
    defaultsLink.addEventListener("click", () => {
      state.excludedFormats = new Set(
        state.formats.filter((f) => !f.defaultEnabled).map((f) => f.id)
      );
      state.noText = false;
      updateFormatsButton();
      renderFormatsPopout();
      onTriggerSearchImmediate();
    });

    const allLink = document.createElement("button");
    allLink.type = "button";
    allLink.className = "formats-link-btn";
    allLink.textContent = "All";
    allLink.addEventListener("click", () => {
      state.excludedFormats.clear();
      state.noText = false;
      updateFormatsButton();
      renderFormatsPopout();
      onTriggerSearchImmediate();
    });

    const noneLink = document.createElement("button");
    noneLink.type = "button";
    noneLink.className = "formats-link-btn";
    noneLink.textContent = "None";
    noneLink.addEventListener("click", () => {
      state.excludedFormats = new Set(state.formats.map((f) => f.id));
      updateFormatsButton();
      renderFormatsPopout();
      onTriggerSearchImmediate();
    });

    quick.append(defaultsLink, allLink, noneLink);
    header.appendChild(quick);
    formatsPopout.appendChild(header);

    const list = el("div", "formats-list");
    for (const spec of state.formats) {
      const row = el("label", "checkbox-row format-opt-row");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = !state.excludedFormats.has(spec.id);
      cb.addEventListener("change", () => {
        if (cb.checked) {
          state.excludedFormats.delete(spec.id);
        } else {
          state.excludedFormats.add(spec.id);
        }
        updateFormatsButton();
        onTriggerSearchImmediate();
      });
      const extsText = spec.extensions.join(", ");
      row.title = extsText ? `${spec.label} (${extsText})` : spec.label;
      const labelSpan = el("span", "format-opt-label", spec.label);
      const extsSpan = el("span", "format-opt-exts", extsText);
      row.append(cb, labelSpan, extsSpan);
      list.appendChild(row);
    }
    formatsPopout.appendChild(list);

    const footer = el("div", "formats-popout-footer");
    const noTextLabel = el("label", "checkbox-row format-opt-row");
    noTextLabel.title =
      "Skip text-based formats (CSV, TSV, JSONL, JSON), including .gz/.zst streams and archived copies — search binary formats only";
    const noTextCb = document.createElement("input");
    noTextCb.type = "checkbox";
    noTextCb.checked = state.noText;
    noTextCb.addEventListener("change", () => {
      state.noText = noTextCb.checked;
      updateFormatsButton();
      onTriggerSearchImmediate();
    });
    noTextLabel.append(
      noTextCb,
      el("span", "format-opt-label", "Skip text formats (--no-text)"),
      el("span", "format-opt-exts", "binary formats only")
    );
    footer.appendChild(noTextLabel);
    formatsPopout.appendChild(footer);

    // Databases section (discovered via dataSearchSource v1)
    const dbSection = el("div", "formats-popout-section");
    const dbHeader = el("div", "formats-popout-header");
    dbHeader.appendChild(
      el("span", "formats-popout-title", state.dbStatus.label ?? "Databases")
    );

    if (state.dbStatus.installed) {
      const dbActions = el("div", "formats-quick-actions");
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "formats-link-btn";
      addBtn.textContent = "+ Add";
      addBtn.addEventListener("click", () => {
        closeFormatsPopout();
        postMessage({ type: "addDbConnection" });
      });

      const manageBtn = document.createElement("button");
      manageBtn.type = "button";
      manageBtn.className = "formats-link-btn";
      manageBtn.textContent = "Manage";
      manageBtn.addEventListener("click", () => {
        closeFormatsPopout();
        postMessage({ type: "manageDbConnections" });
      });

      dbActions.append(addBtn, manageBtn);
      dbHeader.appendChild(dbActions);
      dbSection.appendChild(dbHeader);

      if (state.dbStatus.connections.length === 0) {
        dbSection.appendChild(
          el(
            "div",
            "formats-db-note",
            "No saved connections yet. Click + Add to connect MySQL or Postgres."
          )
        );
      } else {
        const dbModeBadgeText =
          state.mode === "where"
            ? "Col : Value"
            : state.scope === "schema"
              ? "schema"
              : state.scope === "all"
                ? "schema only"
                : "skipped";

        const dbList = el("div", "formats-list");
        for (const conn of state.dbStatus.connections) {
          const rowWrap = el("div", "format-db-row");
          const row = el("label", "checkbox-row format-opt-row format-db-label");
          row.title = conn.detail ? `${conn.name} — ${conn.detail}` : conn.name;
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = !state.excludedDbConnections.has(conn.id);
          cb.addEventListener("change", () => {
            if (cb.checked) {
              state.excludedDbConnections.delete(conn.id);
            } else {
              state.excludedDbConnections.add(conn.id);
            }
            updateFormatsButton();
            onRenderDbModeHint();
            onTriggerSearchImmediate();
          });
          row.append(
            cb,
            el("span", "format-opt-label", conn.name),
            el("span", "format-opt-exts", conn.detail)
          );

          const modeBadge = el("span", "format-db-badge", dbModeBadgeText);

          const openBtn = document.createElement("button");
          openBtn.type = "button";
          openBtn.className = "action-pill";
          openBtn.textContent = "↗";
          openBtn.title = `Open ${conn.name} in DripView`;
          openBtn.addEventListener("click", () => {
            closeFormatsPopout();
            postMessage({
              type: "openDbConnection",
              uri: conn.uri,
              format: conn.format,
            });
          });

          rowWrap.append(row, modeBadge, openBtn);
          dbList.appendChild(rowWrap);
        }
        dbSection.appendChild(dbList);
        dbSection.appendChild(
          el(
            "div",
            "formats-db-note",
            "Text mode searches cached schema · Col : Value queries rows (Enter)"
          )
        );
      }
    } else {
      dbSection.appendChild(dbHeader);
      const installBtn = document.createElement("button");
      installBtn.type = "button";
      installBtn.className = "formats-install-btn";
      installBtn.append(
        el("span", "format-opt-label", "+ Connect MySQL / Postgres…"),
        el("span", "format-opt-exts", "Install DripDB extension")
      );
      installBtn.addEventListener("click", () => {
        closeFormatsPopout();
        postMessage({ type: "installDbExtension" });
      });
      dbSection.appendChild(installBtn);
    }

    formatsPopout.appendChild(dbSection);
  }

  function closeSqlPopout(restoreFocus = false): void {
    const prevFile = state.openSqlPopoutFile;
    const prevKey = state.openSqlPopoutKey;
    if (!prevFile && !prevKey) return;
    state.openSqlPopoutFile = null;
    state.openSqlPopoutKey = null;
    if (prevFile) {
      onRenderOrUpdateFileGroup(prevFile, true);
    }
    if (restoreFocus && prevKey) {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(prevKey)
          : prevKey.replace(/["\\]/g, "\\$&");
      const trigger = resultsEl.querySelector<HTMLButtonElement>(
        `.sql-popout-trigger[data-popout-key="${escaped}"]`
      );
      trigger?.focus();
    }
  }

  function renderSqlPopout(
    filePath: string,
    archivePath: string[] | undefined,
    format: DataFormat,
    table: string | null,
    matches: MatchEvent[],
    truncated: boolean,
    hasValueMatches: boolean
  ): HTMLElement {
    const popout = el("div", "sql-popout");
    const isRemoteDb = isRemoteDbFormat(format);
    const isZipArchive = Boolean(archivePath?.length);
    const archiveFields = isZipArchive ? { archivePath } : {};
    const uniqueRows = new Set(
      matches
        .filter(
          (m): m is Extract<MatchEvent, { kind: "value" }> => m.kind === "value"
        )
        .map((m) => m.row)
    );

    if (isZipArchive) {
      popout.appendChild(
        el(
          "div",
          "sql-popout-note",
          "Uses DuckDB zip:// URI (requires zipfs extension)"
        )
      );
    }

    // Variant 1: Exact matched rows (or WHERE filter for remote DBs)
    const exactSec = el("div", "sql-popout-section");
    const exactHeader = el(
      "div",
      "sql-popout-title",
      isRemoteDb && hasValueMatches
        ? "Filtered query (WHERE)"
        : "Matched rows (exact)"
    );
    const exactMeta = el(
      "div",
      truncated ? "sql-popout-note warn" : "sql-popout-note",
      !hasValueMatches
        ? "Schema preview (top 100 rows, matched columns pinned)"
        : isRemoteDb
          ? "Filters remote table by matched value (LIMIT 200)"
          : truncated
            ? `⚠ Capped at first ${uniqueRows.size} matched row${uniqueRows.size === 1 ? "" : "s"}`
            : `Exact · ${uniqueRows.size} matched row${uniqueRows.size === 1 ? "" : "s"}`
    );
    const exactBtns = el("div", "sql-popout-actions");

    const copyExactBtn = document.createElement("button");
    copyExactBtn.type = "button";
    copyExactBtn.className = "popout-btn";
    copyExactBtn.textContent = "Copy SQL";
    copyExactBtn.addEventListener("click", () => {
      closeSqlPopout();
      postMessage({
        type: "copySql",
        scope: "file",
        path: filePath,
        ...archiveFields,
        format,
        table,
        matches,
        truncated,
        mode: isRemoteDb ? "full_filter" : "exact",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
        matchWholeWord: state.matchWholeWord,
      });
    });

    const openExactBtn = document.createElement("button");
    openExactBtn.type = "button";
    openExactBtn.className = "popout-btn primary";
    openExactBtn.textContent = "Open in Viewer";
    openExactBtn.addEventListener("click", () => {
      closeSqlPopout();
      postMessage({
        type: "openFileMatches",
        path: filePath,
        ...archiveFields,
        format,
        table,
        matches,
        truncated,
        sqlMode: isRemoteDb ? "full_filter" : "exact",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
        matchWholeWord: state.matchWholeWord,
      });
    });

    exactBtns.append(copyExactBtn, openExactBtn);
    exactSec.append(exactHeader, exactMeta, exactBtns);
    popout.appendChild(exactSec);

    // Variant 2: Full-file filter (uncapped, local file formats only)
    if (hasValueMatches && !isRemoteDb) {
      const fullSec = el("div", "sql-popout-section");
      const fullHeader = el(
        "div",
        "sql-popout-title",
        "Full-file filter (uncapped)"
      );
      const isRegexNote =
        state.mode === "pattern" && (state.useRegex || state.matchWholeWord);
      const fullMeta = el(
        "div",
        isRegexNote ? "sql-popout-note warn" : "sql-popout-note",
        isRegexNote
          ? "⚠ Uses DuckDB RE2 regexp_matches(); may differ from dripgrep (Rust regex) on Unicode \\w/\\b or nested types."
          : "Uncapped · filters entire file across hit columns"
      );
      const fullBtns = el("div", "sql-popout-actions");

      const copyFullBtn = document.createElement("button");
      copyFullBtn.type = "button";
      copyFullBtn.className = "popout-btn";
      copyFullBtn.textContent = "Copy SQL";
      copyFullBtn.addEventListener("click", () => {
        closeSqlPopout();
        postMessage({
          type: "copySql",
          scope: "file",
          path: filePath,
          ...archiveFields,
          format,
          table,
          matches,
          truncated,
          mode: "full_filter",
          searchMode: state.mode,
          pattern: state.pattern,
          whereColumn: state.whereColumn,
          whereValue: state.whereValue,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
          matchWholeWord: state.matchWholeWord,
        });
      });

      const openFullBtn = document.createElement("button");
      openFullBtn.type = "button";
      openFullBtn.className = "popout-btn primary";
      openFullBtn.textContent = "Open in Viewer";
      openFullBtn.addEventListener("click", () => {
        closeSqlPopout();
        postMessage({
          type: "openFileMatches",
          path: filePath,
          ...archiveFields,
          format,
          table,
          matches,
          truncated,
          sqlMode: "full_filter",
          searchMode: state.mode,
          pattern: state.pattern,
          whereColumn: state.whereColumn,
          whereValue: state.whereValue,
          useRegex: state.useRegex,
          matchCase: state.matchCase,
          matchWholeWord: state.matchWholeWord,
        });
      });

      fullBtns.append(copyFullBtn, openFullBtn);
      fullSec.append(fullHeader, fullMeta, fullBtns);
      popout.appendChild(fullSec);
    }

    return popout;
  }

  function buildOpenMatchesButton(
    group: FileResultGroup,
    table: string | null,
    matches: MatchEvent[],
    title: string
  ): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "action-pill";
    btn.textContent = "↗";
    btn.title = title;
    btn.addEventListener("click", () => {
      postMessage({
        type: "openFileMatches",
        path: group.path,
        ...(group.archivePath?.length ? { archivePath: group.archivePath } : {}),
        format: group.format,
        table,
        matches,
        truncated: group.truncated,
        sqlMode: "exact",
        searchMode: state.mode,
        pattern: state.pattern,
        whereColumn: state.whereColumn,
        whereValue: state.whereValue,
        useRegex: state.useRegex,
        matchCase: state.matchCase,
        matchWholeWord: state.matchWholeWord,
      });
    });
    return btn;
  }

  function buildSqlAndOpenActions(
    group: FileResultGroup,
    groupKey: string,
    table: string | null,
    matches: MatchEvent[],
    popoutKey: string
  ): HTMLElement {
    const actions = el("div", "file-actions");
    const isPopOpen = state.openSqlPopoutKey === popoutKey;
    if (isPopOpen) {
      actions.classList.add("pinned");
    }

    const sqlPopBtn = document.createElement("button");
    sqlPopBtn.type = "button";
    sqlPopBtn.className = isPopOpen
      ? "action-pill sql-popout-trigger active"
      : "action-pill sql-popout-trigger";
    sqlPopBtn.dataset.popoutKey = popoutKey;
    sqlPopBtn.setAttribute("aria-haspopup", "dialog");
    sqlPopBtn.setAttribute("aria-expanded", String(isPopOpen));
    sqlPopBtn.textContent = "SQL ▾";
    sqlPopBtn.title = "SQL options (exact matched rows vs. full-file filter)";
    sqlPopBtn.addEventListener("click", () => {
      const prevFile = state.openSqlPopoutFile;
      if (state.openSqlPopoutKey === popoutKey) {
        state.openSqlPopoutKey = null;
        state.openSqlPopoutFile = null;
      } else {
        state.openSqlPopoutKey = popoutKey;
        state.openSqlPopoutFile = groupKey;
      }
      if (prevFile && prevFile !== groupKey) {
        onRenderOrUpdateFileGroup(prevFile, true);
      }
      onRenderOrUpdateFileGroup(groupKey, true);
    });
    actions.appendChild(sqlPopBtn);

    actions.appendChild(
      buildOpenMatchesButton(
        group,
        table,
        matches,
        table
          ? `Open matched rows in ${table}`
          : "Open matched rows in data viewer"
      )
    );

    return actions;
  }

  return {
    updateFormatsButton,
    closeFormatsPopout,
    renderFormatsPopout,
    closeSqlPopout,
    renderSqlPopout,
    buildOpenMatchesButton,
    buildSqlAndOpenActions,
  };
}
