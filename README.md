<h1 align="middle">EarthQL</h1>

<h3 align="middle">macOS desktop database client for **PostgreSQL, MySQL, Databricks and Microsoft SQL Server**.
Electron + React + TypeScript. Version 0.1 (first release scope).</h3>

<p align="center">
  <img align="middle" src="apps/desktop/src/renderer/public/earthql.png" width="96" height="96" alt="">
</p>

<p align="center">
    <a href="https://github.com/alkaline1024/earthql/releases/latest/download/EarthQL.arm64-mac.dmg">
        <img src="https://img.shields.io/badge/-Download-4EE9A3?style=for-the-badge" alt="Download">
    </a>
</p>

## Install and update

Download the macOS installer from [GitHub Releases](https://github.com/alkaline1024/earthql/releases) and drag EarthQL to **Applications**. If macOS blocks the first launch, see the [installation steps](RELEASING.md). Supported builds silently check for updates at launch and every 30 minutes; use the **Update** button when one is available, or **Help → Check for Updates…** to check manually. Download progress is shown as a percentage. See the [release guide](RELEASING.md) for preparing and publishing a release.

## Run

```bash
npm install          # also applies patches/ (see "SQL Server DECIMAL" below)
npm run dev          # start the app with hot reload
npm run dist:mac     # build apps/desktop/release/EarthQL-<version>-arm64-mac.dmg (ad-hoc signed)
```

Requires Node 20+ and macOS 12+. `dist:mac:universal` builds Apple Silicon + Intel; it needs the x64 optional
native packages (`@napi-rs/keyring-darwin-x64`, Databricks kernel) installed as well.

In **Settings → Appearance**, choose the Classic or Modern UI style independently of the color theme. Classic is the default; both choices are saved on this Mac.

For SQL Server, leave Database empty to connect to the login's default database, enter a database, or use **…** to search the databases visible to the login. Azure SQL Database lists databases through `master` and connects to each database separately; database visibility and access depend on the login's permissions.

For Databricks, paste an OAuth M2M JDBC URL (`AuthMech=11;Auth_Flow=1`) into **JDBC URL** to fill the connection fields. Review the settings and save; the client secret is stored in Keychain, not in the profile or the URL field. Other JDBC options and authentication flows are not imported.

PostgreSQL, MySQL and SQL Server profiles can connect through an SSH tunnel using a key loaded in the SSH agent (`SSH_AUTH_SOCK`). Enter the SSH host, user, port and independently verified OpenSSH SHA256 host-key fingerprint. EarthQL rejects a fingerprint mismatch and does not store SSH private keys or passwords. MySQL's Verify certificate mode is not supported through a tunnel; Databricks tunneling is not supported.

## Workspaces

Open the **Workspaces** menu in the lower-left corner to create a named workspace, save a copy of the current workspace, or reopen the latest session. Use a saved workspace’s **⋯** menu or right-click it to rename, duplicate, or delete it. EarthQL saves tab order, groups, split panels, SQL drafts, and the current table view on this Mac. Reopening reconnects to the saved profiles and restores the editors. To run a restored SQL draft, use **Run** in its editor.

Drag a connection between rows in the workspace sidebar to reorder it. Drop it in the middle of another connection to share a tab bar. A tinted border marks connections in the same group. Drag the grip at the top to move the entire group, or right-click it to ungroup all members or add the other open connections. Drag a connection out of the group or right-click it and choose **Separate from Group** to return to separate tabs. Use ⌘-click to select individual connections or ⇧-click for a range, then right-click a selected row and choose **Group Selected Connections** or drag the selection together. Use **Add Selected Connections to Group** in the target group’s grip menu to move a selection into it. Order and group membership are saved with the workspace.

**Default Workspace** is always available above **Saved workspaces**. It keeps its own connections and tabs when you switch to a named workspace. To keep a named copy of the current workspace, choose **Save Workspace As…**.

EarthQL starts on **Connections** by default. In **Settings → General → On Startup**, you can choose to automatically open the latest workspace or a selected saved workspace.

## Move connections between EarthQL and TablePlus

- **TablePlus → EarthQL:** Export in TablePlus for macOS with a file password. Select **Include database passwords** to transfer them. In EarthQL, open **Connections → Import**, enter the file password, and choose the `.tableplusconnection` file. EarthQL saves included database passwords to Keychain for new or matching profiles that need a password. `Connections.plist` imports profile settings only.
- **EarthQL → TablePlus:** Open **Connections → Export**, choose the selected connection or all supported connections, and set a file password. On the TablePlus welcome screen, choose **Import Connection → From File** and use the same password. Enter each database password in TablePlus after import.
- PostgreSQL, MySQL, and SQL Server profiles transfer. EarthQL imports connections from groups into its flat list, skips duplicate profiles, and skips profiles that require unsupported SSH, socket, or authentication settings. EarthQL SSH-tunneled profiles are skipped on export. Review TLS settings after transfer when using custom certificates or SQL Server.

## Table filters

Filter rows support AND / OR, IN lists and Raw SQL conditions. Changing AND / OR on an applied row updates the results immediately; other edits require Apply or Apply All. For example, `id IN (1, 2) OR id = 3` matches IDs 1, 2 and 3, while AND matches none.

**Add row** and **Duplicate** append green pending rows directly to the grid. Edit them in place, then **Save** to insert them; **Discard** or deleting a pending row removes it without writing to the database. Identity/generated columns use DEFAULT; duplicated primary keys are reset so manual keys can be entered. DEFAULT and NULL remain distinct from empty text.

With the grid focused, **Copy Rows** (⌘C) followed by **Paste Rows** (⌘V) stages new rows rather than overwriting existing rows. Full-width external TSV can also be pasted as rows; **Paste Cells** and **Paste into selected cells** (⌘⇧V) retain cell-editing behavior. Text editors keep native paste. Copied rows within EarthQL preserve NULL, embedded tabs/newlines and exact numeric strings; copied columns must match the target table. Pending rows participate in unsaved-change protection. On transactional tables, Save applies existing edits and new inserts in one transaction. A failed save retains drafts; an unknown commit outcome blocks retry until Discard and refresh.

Click **SQL** at the left of the filter footer to inspect the executed SQL and bound values for the last submitted filters, sort and page. After a filter error, it shows a rebuilt preview of that request instead. Unapplied edits are excluded. Restart the desktop dev app after changing main-process SQL generation; renderer hot reload alone does not update it.

## Bookmarked tables and views

Right-click a table or view and choose **Add to Bookmarks**, or drag one or more selected tables or views from the object tree directly into Bookmarks or a bookmark folder. Opening a bookmark also expands the object tree and selects the original table or view. Bookmarks and the section's open or closed state are saved per connection profile. Use **New Folder** or the Bookmarks context menu to create folders, rename or delete folders, and move bookmarks between folders. Select multiple bookmarks with ⌘-click or ⇧-click to move them together. Drag entries to reorder them or into a folder, and drop a bookmark on the Bookmarks heading to move it back to the top level. Drag the divider above Bookmarks to resize the section. Deleting a folder keeps its bookmarks. Bookmarks can be removed from the section or the context menu. Right-click an object or container and choose **Copy full path** to copy its dot-separated path; multiple selected tables or views are copied one per line.

## Search and saved queries

Use **Search all…** in the sidebar to search accessible tables and views across databases and schemas, or search their column names. Column searches read metadata for each object and may take time; inaccessible locations are listed separately. A separately scoped connection searches only its scope.

In table data, **Save filters…** saves the currently applied filters and sort for that table and connection profile on this Mac. Saved filter values are stored locally. Select a saved filter to load or delete it.

Query history can be filtered by SQL text, status, date, and open connection. Saved queries can act as snippets: write placeholders such as `{{customer_id}}`, then choose **Fill variables…**. Values are substituted as SQL text, not bound parameters; quote and escape them and review the SQL before running it.

**Explain** shows an estimated plan for the selected or current read-only query on PostgreSQL, MySQL, Databricks, and SQL Server. It does not use `ANALYZE` or execute the query. SQL Server uses an isolated connection and requires SHOWPLAN permission. Connection details show the last-known status and offer a test using a separate connection; this test does not replace the current session.

Connection actions include **ER Diagram**. Choose a database and schema, build the diagram, and select one or more tables to show their direct foreign-key relationships. You can also select tables in the sidebar and choose **Show Selected ER Diagram** from the context menu. The diagram opens across the app window with an icon rail on the left for scanning, table selection, relationship information and export. Search the Tables list by name or path without changing the selection; Select all and Clear apply to all tables, including filtered-out ones. Select an icon to open its sidebar, select it again to close the sidebar, or drag the sidebar's right edge to resize it. Use the separate-window button beside the full-window control to move the diagram into its own window without rescanning; its connection must remain open to scan again. Drag table headers to arrange them. Hover or select a relationship to highlight it above other lines. Drag its midpoint handles perpendicular to the segment to adjust its path, drag elsewhere on a segment to add a bend, or reset its points. Drag or scroll the canvas to pan freely; pan mode also lets you drag over tables and lines. Use the zoom controls, fit-to-view, or ⌘ and scroll for 5% zoom steps, and expand a table to see all its columns. **Export as PNG** saves the entire diagram, including off-screen tables, in its current expanded or collapsed state. After saving, open the PNG or reveal it in its folder from the export panel. EarthQL scans the selected tables' schemas to find incoming relationships; referenced columns from external tables are inferred from relationship metadata, and incoming relationships from unscanned schemas are not included. Inaccessible or unsupported metadata is flagged as incomplete. The Databricks driver currently does not provide foreign-key targets, so those relationships cannot be drawn.

Hover over a table or relationship and use its settings icon to customize its appearance. Table display names and table and relationship colors apply only to the current diagram; they do not change the database. They are retained when moving the diagram to a separate window, but not after closing or rescanning it.

## Local AI

On Apple Silicon with macOS 13.3 or later, click **Ask AI** at the right of the workspace tab bar to open the chat sidebar. Use **Chat** (the default) to discuss SQL or ask a follow-up, or **SQL** to generate a read query. Messages and explanations display Markdown. Add messages to the queue while the model is answering. Conversations remain open when switching tabs, and **Conversations** reopens locally saved chats. Use **+ tab name** to attach a snapshot of the current SQL, table structure, or new-table draft to the next message (up to 3,500 characters). The snapshot excludes table rows. Choose a model next to the send button or in **Settings → Local AI**. Download its weights once to use it offline. The bundled llama.cpp runtime unloads after one minute of inactivity. Open a generated query in a separate SQL tab to review and run it.

**Response language** in Chat and **Settings → Local AI** offers **Match question**, **ไทย**, and **English**. The app remembers the preference for AI explanations and conversation titles. **Settings → Language** controls the language of the app interface and release notes separately. Database identifiers, SQL syntax, and model names use their original spelling.

| Model | Download | Recommended Mac unified memory | Good starting point for |
| --- | ---: | ---: | --- |
| Qwen2.5-Coder 1.5B (default) | 1.12 GB | 8 GB | Simple English SELECTs and small edits when memory is limited |
| Qwen3 4B | 2.50 GB | 8 GB | Everyday Thai and English SQL |
| Gemma 4 E4B | 5.15 GB | 16 GB | Short Thai or English SQL requests and targeted edits |
| Gemma 4 12B | 6.98 GB | 16 GB, 24 GB for multitasking | Joins, aggregation, and edits with multiple conditions |
| Ministral 3 8B Instruct | 5.20 GB | 16 GB | English SQL drafts and clearly scoped edits |

Apple Silicon shares unified memory between CPU and GPU. The recommendations cover one active model plus its context, macOS, and other apps. Available memory and speed depend on the rest of the workload. The download column shows disk usage.

For a new chat, the local model generates a title before the conversation is saved. If title generation fails or is cancelled, the chat remains unsaved. Open Ask AI with ⌘I; Beautify SQL defaults to ⌘⌥B. Both shortcuts can be changed in Settings → Shortcuts.

In a SQL tab, **Edit with AI** proposes a generated or edited query using the current tab as context (up to 3,500 characters). Press **↵** to generate, **⇧↵** for a newline, or use **@** to include a table. After a query error, **Fix with AI** pre-fills the error and failed statement in the same editor; rerun the query first if the SQL or database context has changed. Review the diff before applying it as one undoable edit; a changed query or database context requires a new proposal. The proposal is never run automatically.

Type `@` or click **@** in the Ask AI request to search for a table. Click a suggestion or press **⇥** or **⏎** to insert its qualified name and include its available columns in the request. The workspace welcome screen also has an **Ask AI** button. Runtime and model files are separate from the app's database connections.

Packaged Mac builds stage the pinned runtime automatically. To try Local AI in development, run `npm run local-ai:prepare -w @earthql/desktop` before `npm run dev`.

Run the opt-in Local AI benchmark with the model files installed and `mysqld` on PATH. Set `EARTHQL_AI_BENCH_DIR` to use weights in an additional directory. Set `EARTHQL_AI_BENCH_MODELS` to `all` or a comma-separated list of model IDs. The test uses a disposable MySQL instance with `ONLY_FULL_GROUP_BY` and reports the result and time for each case.

```sh
EARTHQL_AI_BENCH_MODELS=all npm run test:integration -- apps/desktop/test/local-ai-models.integration.test.ts
```

### Local model benchmark results

On an Apple M3 Mac with 16 GB unified memory, each model received four draft requests (short and detailed in both languages), four chat requests (including Thai-to-English and English-to-Thai reply preferences), two SQL edits, and one MySQL error repair. The benchmark checks result rows on the same temporary MySQL schema. It also checks the requested explanatory language and runnable Markdown SQL blocks for Chat, and preservation of an unrelated statement for the multi-statement edit.

| Model | Thai drafts | English drafts | Chat | Edit and Fix | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Qwen2.5-Coder 1.5B | 0/2 | 1/2 | 0/4 | 1/3 | 2/11 |
| Qwen3 4B | 2/2 | 1/2 | 3/4 | 3/3 | 9/11 |
| Gemma 4 E4B | 1/2 | 1/2 | 3/4 | 3/3 | 8/11 |
| Gemma 4 12B | 2/2 | 2/2 | 3/4 | 3/3 | 10/11 |
| Ministral 3 8B Instruct | 1/2 | 2/2 | 3/4 | 3/3 | 9/11 |

Qwen3 4B is the starting point for day-to-day Thai work. Gemma 4 12B passed all four drafts and all three edits and repairs. Chat took roughly 42–58 seconds on this Mac, and one Thai question received a Thai explanation despite English being selected. Gemma 4 E4B handled both short drafts and all edits and repairs. Its detailed drafts lost the zero-count customer. Ministral 3 8B passed both English drafts and finished the English explanation case, while one Thai draft referenced a missing column and one requested Thai explanation reached the output limit. These results cover this benchmark fixture and sampling run.

## Production confirmation

Connections whose environment label contains `prod` require confirmation before table writes, imports, table actions, and SQL execution. All SQL is confirmed, including queries that appear read-only, because database functions can have side effects. Cancellation sends no operation to the database. This is a warning, not a substitute for database permissions.

## Layout

| Package | Role |
| --- | --- |
| `packages/core` (`@earthql/core`) | Shared types, driver interface, SQL dialect builders (browse / insert / create table), statement splitter, query runner with cancel + row limits, error classification and secret redaction, CSV. No I/O. |
| `packages/driver-postgres` | `pg` + `pg-cursor`. database → schema → table/view. Cancel via `pg_cancel_backend`. |
| `packages/driver-mysql` | `mysql2` streaming with back-pressure. database → table/view. Cancel via `KILL QUERY`. |
| `packages/driver-mssql` | `mssql`/`tedious`, SQL login. database → schema → table/view. Cancel via TDS attention. |
| `packages/driver-databricks` | `@databricks/sql`, OAuth M2M or access token. catalog → schema → table/view (Unity Catalog). |
| `apps/desktop` | Electron app. `src/main`: Keychain, profiles, sessions, IPC (all database clients live here). `src/renderer`: React UI. `src/shared/api.ts`: the IPC contract. |

Design rules the code follows:

- Secrets (password, client secret, access token) are stored only in the macOS Keychain (service `EarthQL`, account `<profileId>:<field>`) and are never sent back to the UI. Listing or editing profiles does not read them; connecting, testing a connection, or listing databases reads only the needed secret. The form cannot confirm whether an existing secret is saved until a connection is attempted. Error messages pass through `redact()`.
- EarthQL uses free ad-hoc signing; after an app update macOS may ask for the login Keychain password again when a saved credential is used, even if Always Allow was previously selected.
- Every user value is bound as a parameter. Only quoted identifiers and explicitly chosen default *expressions* are written into SQL. Insert / Create statements are rebuilt in the main process from the form spec — the UI never sends write SQL.
- Results keep column order and duplicate names, keep `NULL` distinct from `''`, and keep BIGINT / DECIMAL exact (strings).
- Cancel is two-step: *requested* when the request is sent, *confirmed* only when the database reports the cancellation error.
- A write whose connection drops before a reply is reported as **outcome unknown**, never as failed.
- Insert availability = driver capability → object type (views are blocked) → the account's privilege where the database can answer; otherwise the database enforces it and the error is explained.

## Tests

```bash
npm test                                   # unit tests (SQL builders, splitter, runner, CSV, redaction)
docker compose -f test/docker-compose.yml up -d
EARTHQL_IT_PG="127.0.0.1:55432:postgres:Eq-test-pw1:earthql" \
EARTHQL_IT_MYSQL="127.0.0.1:53306:root:Eq-test-pw1:earthql" \
EARTHQL_IT_MSSQL="127.0.0.1:51433:sa:Eq-test-pw1!:earthql" \
EARTHQL_IT_SETUP_RO=1 npm run test:integration
```

Unit tests include a shared four-driver SQL/error contract, mocked discovery for each driver, and Databricks session
and authentication tests. Integration tests exercise PostgreSQL, MySQL and SQL Server against real databases:
connection and errors, discovery, structure, inserts, filters, paging, grid saves, precision, cancellation and
autocomplete. Set `EARTHQL_IT_SETUP_RO=1` to also test read-only privileges.

Databricks integration tests require a real SQL warehouse and an identity allowed to create and drop a disposable
table in a dedicated test schema. Set `EARTHQL_IT_DATABRICKS_HOST`, `EARTHQL_IT_DATABRICKS_HTTP_PATH`,
`EARTHQL_IT_DATABRICKS_CATALOG`, `EARTHQL_IT_DATABRICKS_SCHEMA` and `EARTHQL_IT_DATABRICKS_TOKEN` in your
environment (do not commit credentials), then run `npm run test:integration`. The suite covers connection,
authentication, discovery, structure, insertion, filters, SQL errors, autocomplete and unsupported grid edits.
Unset drivers are skipped; a partially configured Databricks workspace fails the configuration check.
Set `EARTHQL_IT_REQUIRE_ALL=1` to make the run fail unless all four drivers are configured. Skipped tests do not
constitute real-database coverage.

## SQL Server DECIMAL

`tedious` converts DECIMAL/NUMERIC to JavaScript floats, which loses digits beyond ~15. `patches/tedious+20.4.3.patch`
(applied by `patch-package` on `npm install`) makes it return exact decimal strings. If you upgrade `mssql`/`tedious`,
regenerate the patch and re-run the integration tests.

## Databricks connection

- **OAuth M2M**: Server Hostname, HTTP Path, `client_id`, `client_secret` of a service principal. The driver requests
  tokens with the client-credentials grant and requests a new one when it expires. On `*.azuredatabricks.net`
  it uses Databricks OAuth unless an Azure tenant ID is entered (Microsoft Entra service principal).
- **Access token**: a PAT or OAuth bearer token, sent as `Authorization: Bearer`. When it expires, edit the token in
  the same profile and reconnect.
- Test Connection opens a session (waits for a stopped warehouse to start) and runs `SELECT 1`.
- The SQL Query shows *waiting for warehouse* / *queued* / *running* from the operation state.

## Feedback

Open **Help → Send Feedback…** to report a bug or suggest an improvement. You can review, crop, or black out a screenshot before choosing to attach it. See [Feedback setup](feedback/README.md) to set up a Google Sheet and private Drive folder, and to ship a build with the inbox already configured.

## Known limitations (v0.1)

- Databricks rows come back keyed by column name, so duplicate column names in one result show one value (a notice says so).
- MySQL `SLEEP()` / `BENCHMARK()` return normally when killed, so their cancellation shows as "finished before the cancel took effect".
- MySQL insert privileges are read from `information_schema`; with active roles the answer is "unknown" and the server decides.
- SQL Server MONEY in ad-hoc SQL results is a JS number (exact in table browsing).
- Binary values are previewed as the first 64 bytes of hex (also in CSV).
- UI text is English.

## Open items from the plan

- Minimum macOS version (configured as 12.0) and whether Intel builds are required.
- Database versions for acceptance (tested here: PostgreSQL 17, MySQL 8.4, SQL Server 2022).
- Databricks cloud provider, SQL warehouse, and credentials for both auth modes — needed to run the acceptance checks.
- VPN requirements.
