import {
  APP_FONT_SIZES,
  APP_FONT_WEIGHTS,
  MAX_FONT_FAMILY_LENGTH,
  type AppFontFamily,
  type AppFontSize,
  type AppFontWeight,
} from "../appearance-font";
import { useAppMessage, APP_LANGUAGES, useAppLanguage } from "../app-language";
import { localizeUiText } from "../../../shared/ui-labels";
import { UiLabel } from "./LocalizedText";
import { LocalAiSettings } from "./LocalAi";
import { useId, useState, type CSSProperties } from "react";
import { LIMITS, NO_LIMIT, type Theme, type UiStyle, useApp } from "../store";
import { Modal } from "./common";
import { ColumnSuggestionSettings } from "./ColumnSuggestions";
import { BackupSettings } from "./BackupSettings";
import { ShortcutSettings } from "./ShortcutSettings";

import type { KeybindingOverrides } from "../../../shared/keybindings";
import { THEME_OPTIONS } from "../themes";
import type { WorkspaceStartup } from "../workspaces";

function LanguageSettings() {
  const { language, select } = useAppLanguage();
  const text = useAppMessage();
  const group = useId();

  return (
    <section>
      <h3 className="settings-h">
        <UiLabel>App language</UiLabel>
      </h3>
      <p className="muted" lang={language}>
        {text("settingsDialog.chooseTheLanguageForInAppDescriptionsHints")}
      </p>
      <div
        className="row settings-language-options"
        role="radiogroup"
        aria-label={localizeUiText(language, "App language")}
      >
        {APP_LANGUAGES.map((option) => (
          <label className="check" key={option} lang={option}>
            <input
              type="radio"
              name={group}
              value={option}
              checked={language === option}
              onChange={() => select(option)}
            />
            {option === "en" ? "English" : "ไทย"}
          </label>
        ))}
      </div>
    </section>
  );
}

export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const text = useAppMessage();
  const { startup, startupId, saved } = useApp((s) => s.workspaceLibrary);
  const setWorkspaceStartup = useApp((s) => s.setWorkspaceStartup);
  const selectedWorkspace =
    saved.find(({ id }) => id === startupId) ?? saved[0];
  const autoThemes = useApp((s) => s.autoThemes);
  const language = useAppLanguage((state) => state.language);
  const setAutoTheme = useApp((s) => s.setAutoTheme);
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const uiStyle = useApp((s) => s.uiStyle);
  const setUiStyle = useApp((s) => s.setUiStyle);
  const appFont = useApp((s) => s.appFont);
  const setAppFont = useApp((s) => s.setAppFont);
  const defaultRowLimit = useApp((s) => s.defaultRowLimit);
  const setDefaultRowLimit = useApp((s) => s.setDefaultRowLimit);
  const beautifyUppercase = useApp((s) => s.beautifyUppercase);
  const setBeautifyUppercase = useApp((s) => s.setBeautifyUppercase);
  const sqlRunDefault = useApp((s) => s.sqlRunDefault);
  const setSqlRunDefault = useApp((s) => s.setSqlRunDefault);
  const exportInBackground = useApp((s) => s.exportInBackground);
  const setExportInBackground = useApp((s) => s.setExportInBackground);
  const exportSuccessDialog = useApp((s) => s.exportSuccessDialog);
  const setExportSuccessDialog = useApp((s) => s.setExportSuccessDialog);
  const [tab, setTab] = useState<
    "general" | "shortcuts" | "backup" | "local-ai" | "column-suggestions"
  >("general");
  const [working, setWorking] = useState(false);
  const savedShortcuts = useApp((s) => s.keybindings);
  const saveKeybindings = useApp((s) => s.saveKeybindings);
  const [shortcutDraft, setShortcutDraft] = useState<KeybindingOverrides>();
  const shortcuts = shortcutDraft ?? savedShortcuts;
  const hasOverrides = Object.keys(shortcuts).length > 0;
  const shortcutsChanged =
    Object.keys(shortcuts).length !== Object.keys(savedShortcuts).length ||
    Object.entries(shortcuts).some(
      ([id, value]) => savedShortcuts[id] !== value,
    );
  const shortcutFooter =
    tab === "shortcuts" && (hasOverrides || shortcutsChanged) ? (
      <>
        <button
          type="button"
          className="btn"
          disabled={!hasOverrides}
          onClick={() => setShortcutDraft({})}
        >
          <UiLabel>Restore to default</UiLabel>
        </button>
        <span className="spacer" />
        {shortcutsChanged && (
          <>
            <button
              type="button"
              className="btn"
              onClick={() => setShortcutDraft(undefined)}
            >
              <UiLabel>Cancel</UiLabel>
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                if (saveKeybindings(shortcuts)) setShortcutDraft(undefined);
              }}
            >
              <UiLabel>Save changes</UiLabel>
            </button>
          </>
        )}
      </>
    ) : undefined;

  return (
    <Modal
      title="Settings"
      footer={shortcutFooter}
      onClose={() => {
        if (!working) onClose();
      }}
    >
      <div
        className="segmented settings-tabs"
        role="tablist"
        aria-label={localizeUiText(language, "Settings sections")}
      >
        <button
          type="button"
          role="tab"
          disabled={working}
          aria-selected={tab === "general"}
          className={tab === "general" ? "on" : ""}
          onClick={() => setTab("general")}
        >
          <UiLabel>General</UiLabel>
        </button>
        <button
          type="button"
          role="tab"
          disabled={working}
          aria-selected={tab === "shortcuts"}
          className={tab === "shortcuts" ? "on" : ""}
          onClick={() => setTab("shortcuts")}
        >
          <UiLabel>Shortcuts</UiLabel>
        </button>
        <button type="button" role="tab" disabled={working} aria-selected={tab === "column-suggestions"}
          className={tab === "column-suggestions" ? "on" : ""} onClick={() => setTab("column-suggestions")}>
          <UiLabel>Column suggestions</UiLabel>
        </button>
        <button
          type="button"
          role="tab"
          disabled={working}
          aria-selected={tab === "backup"}
          className={tab === "backup" ? "on" : ""}
          onClick={() => setTab("backup")}
        >
          <UiLabel>Backup / Restore</UiLabel>
        </button>
        <button
          type="button"
          role="tab"
          disabled={working}
          aria-selected={tab === "local-ai"}
          className={tab === "local-ai" ? "on" : ""}
          onClick={() => setTab("local-ai")}
        >
          Local AI
        </button>
      </div>
      <div hidden={tab !== "backup"}>
        <BackupSettings setWorking={setWorking} />
      </div>
      {tab === "column-suggestions" && <ColumnSuggestionSettings />}
      {tab === "local-ai" && <LocalAiSettings />}
      {tab === "shortcuts" && (
        <ShortcutSettings overrides={shortcuts} onChange={setShortcutDraft} />
      )}
      {tab === "general" && (
        <div className="col" style={{ gap: 20 }}>
          <LanguageSettings />

          <section>
            <h4 className="theme-heading">{text("settings.font.heading")}</h4>
            <div className="settings-font-controls">
              <label>
                {text("settings.font.family")}
                <select
                  className="select"
                  value={appFont.family}
                  onChange={(event) =>
                    setAppFont({
                      ...appFont,
                      family: event.target.value as AppFontFamily,
                    })
                  }
                >
                  <option value="system">{text("settings.font.system")}</option>
                  <option value="arial">Arial</option>
                  <option value="verdana">Verdana</option>
                  <option value="tahoma">Tahoma</option>
                  <option value="georgia">Georgia</option>
                  <option value="custom">{text("settings.font.custom")}</option>
                </select>
              </label>
              <label>
                {text("settings.font.size")}
                <select
                  className="select"
                  value={appFont.size}
                  onChange={(event) =>
                    setAppFont({
                      ...appFont,
                      size: Number(event.target.value) as AppFontSize,
                    })
                  }
                >
                  {APP_FONT_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size} px
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {text("settings.font.weight")}
                <select
                  className="select"
                  value={appFont.weight}
                  onChange={(event) =>
                    setAppFont({
                      ...appFont,
                      weight: Number(event.target.value) as AppFontWeight,
                    })
                  }
                >
                  {APP_FONT_WEIGHTS.map((weight) => (
                    <option key={weight} value={weight}>
                      {text(`settings.font.weight.${weight}`)} ({weight})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {appFont.family === "custom" && (
              <div className="col settings-custom-font">
                <label className="col">
                  {text("settings.font.customName")}
                  <input
                    className="input"
                    type="text"
                    value={appFont.customFamily ?? ""}
                    maxLength={MAX_FONT_FAMILY_LENGTH}
                    placeholder="Noto Sans Thai"
                    onChange={(event) =>
                      setAppFont({
                        ...appFont,
                        customFamily: event.target.value,
                      })
                    }
                  />
                </label>
                <span className="muted small">
                  {text("settings.font.customHint")}
                </span>
              </div>
            )}
          </section>

          <section>
            <h3 className="settings-h">
              <UiLabel>Appearance</UiLabel>
            </h3>
            <div
              className="ui-style-options"
              role="radiogroup"
              aria-label="UI style"
            >
              {(
                [
                  {
                    id: "classic",
                    label: "Classic",
                    description: text(
                      "settingsDialog.theFamiliarEarthqlLayout",
                    ),
                  },
                  {
                    id: "modern",
                    label: "Modern",
                    description: text(
                      "settingsDialog.softerSurfacesAndStreamlinedControls",
                    ),
                  },
                ] satisfies {
                  id: UiStyle;
                  label: string;
                  description: string;
                }[]
              ).map((style) => (
                <label
                  key={style.id}
                  className={`ui-style-option${uiStyle === style.id ? " on" : ""}`}
                >
                  <input
                    type="radio"
                    name="ui-style"
                    value={style.id}
                    checked={uiStyle === style.id}
                    onChange={() => setUiStyle(style.id)}
                  />
                  <span
                    className={`ui-style-preview ${style.id}`}
                    aria-hidden="true"
                  >
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="ui-style-copy">
                    <strong>
                      <UiLabel>{style.label}</UiLabel>
                    </strong>
                    <span>{style.description}</span>
                  </span>
                </label>
              ))}
            </div>

            <h4 className="theme-heading">
              <UiLabel>Color theme</UiLabel>
            </h4>
            <div
              role="radiogroup"
              aria-label={localizeUiText(language, "Color theme")}
            >
              {(["auto", "light", "dark"] as const).map((group) => (
                <div
                  key={group}
                  role="group"
                  aria-label={group}
                  className="theme-option-group"
                >
                  <h5>
                    <UiLabel>
                      {group === "auto"
                        ? "Appearance"
                        : group === "light"
                          ? "Light themes"
                          : "Dark themes"}
                    </UiLabel>
                  </h5>
                  <div className="theme-swatch-grid">
                    {THEME_OPTIONS.filter((t) => t.group === group).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        role="radio"
                        aria-checked={theme === t.id}
                        className={`theme-swatch${theme === t.id ? " on" : ""}`}
                        onClick={() => setTheme(t.id)}
                      >
                        <span
                          className={`theme-swatch-preview${t.split ? " split" : ""}`}
                          style={
                            {
                              "--swatch-bg": t.split
                                ? `linear-gradient(135deg, ${THEME_OPTIONS.find((o) => o.id === autoThemes.light)?.bg} 50%, ${THEME_OPTIONS.find((o) => o.id === autoThemes.dark)?.bg} 50%)`
                                : t.bg,
                              "--swatch-primary": t.primary,
                            } as CSSProperties
                          }
                        />
                        <span className="theme-swatch-label">
                          <UiLabel>{t.label}</UiLabel>
                        </span>
                      </button>
                    ))}
                  </div>
                  {group === "auto" && (
                    <>
                      <p className="muted small">
                        {text("settingsDialog.autoFollowsYourMacSLightOrDark")}
                      </p>
                      <div
                        className="row"
                        style={{ marginTop: 8, flexWrap: "wrap" }}
                      >
                        {(["light", "dark"] as const).map((mode) => (
                          <label className="row" key={mode}>
                            <UiLabel>
                              {mode === "light" ? "Light theme" : "Dark theme"}
                            </UiLabel>
                            <select
                              className="select"
                              value={autoThemes[mode]}
                              onChange={(event) =>
                                setAutoTheme(mode, event.target.value as Theme)
                              }
                            >
                              {THEME_OPTIONS.filter(
                                (option) => option.group === mode,
                              ).map((option) => (
                                <option key={option.id} value={option.id}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              ))}
            </div>
          </section>

          <section>
            <h3 className="settings-h">
              <UiLabel>On Startup</UiLabel>
            </h3>
            <div className="col workspace-startup">
              {(
                [
                  ["fresh", "Start on Connections"],
                  ["last", "Automatically open the latest workspace"],
                  ["specific", "Automatically open a saved workspace"],
                ] satisfies [WorkspaceStartup, string][]
              ).map(([value, label]) => (
                <label className="check" key={value}>
                  <input
                    type="radio"
                    name="workspace-startup"
                    checked={startup === value}
                    disabled={value === "specific" && !selectedWorkspace}
                    onChange={() =>
                      setWorkspaceStartup(
                        value,
                        value === "specific"
                          ? selectedWorkspace?.id
                          : undefined,
                      )
                    }
                  />
                  <UiLabel>{label}</UiLabel>
                </label>
              ))}
              {startup === "specific" && selectedWorkspace && (
                <label className="row">
                  Workspace
                  <select
                    className="select"
                    value={selectedWorkspace.id}
                    onChange={(event) =>
                      setWorkspaceStartup("specific", event.target.value)
                    }
                  >
                    {saved.map(({ id, name }) => (
                      <option value={id} key={id}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          </section>

          <section>
            <h3 className="settings-h">
              <UiLabel>SQL Query</UiLabel>
            </h3>
            <div className="col" style={{ gap: 12 }}>
              <label
                className="row"
                style={{ justifyContent: "space-between" }}
              >
                <span>
                  <UiLabel>Default row limit for new SQL tabs</UiLabel>
                </span>
                <select
                  className="select"
                  value={defaultRowLimit}
                  onChange={(e) => setDefaultRowLimit(Number(e.target.value))}
                >
                  <option value={NO_LIMIT}>
                    <UiLabel>No limit</UiLabel>
                  </option>
                  {LIMITS.map((n) => (
                    <option key={n} value={n}>
                      {n.toLocaleString()} {text("settingsDialog.rows")}
                    </option>
                  ))}
                </select>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={beautifyUppercase}
                  onChange={(e) => setBeautifyUppercase(e.target.checked)}
                />
                <UiLabel>Uppercase keywords when formatting (Beautify)</UiLabel>
              </label>
              <div className="row" style={{ justifyContent: "space-between" }}>
                <span>
                  <UiLabel>Default run action</UiLabel>
                </span>
                <div className="segmented">
                  <button
                    type="button"
                    className={sqlRunDefault === "current" ? "on" : ""}
                    onClick={() => setSqlRunDefault("current")}
                  >
                    <UiLabel>Run Current</UiLabel>
                  </button>
                  <button
                    type="button"
                    className={sqlRunDefault === "all" ? "on" : ""}
                    onClick={() => setSqlRunDefault("all")}
                  >
                    <UiLabel>Run All</UiLabel>
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section>
            <h3 className="settings-h">
              <UiLabel>Export</UiLabel>
            </h3>
            <div className="col" style={{ gap: 12 }}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={exportInBackground}
                  onChange={(e) => setExportInBackground(e.target.checked)}
                />
                <UiLabel>Always export in the background</UiLabel>
              </label>
              <span className="muted small">
                {text("settingsDialog.whenOffAProgressDialogAppearsAndYou")}
              </span>
              <label className="check">
                <input
                  type="checkbox"
                  checked={exportSuccessDialog}
                  onChange={(e) => setExportSuccessDialog(e.target.checked)}
                />
                <UiLabel>
                  Show a success dialog when an export completes
                </UiLabel>
              </label>
            </div>
          </section>
        </div>
      )}
    </Modal>
  );
}
