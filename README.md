# Silicon Analyzer

Use the workbench to analyze wide-table measurements by wafer, metric, and run. The browser, application service, and import queue run locally. The Python dependencies provide the plotting assets. See the [Software Development Manual](DEVELOPMENT_MANUAL.md) for product requirements and analysis rules.

## Run Locally

Use Python 3.11 or later from the project directory. After installing the dependencies, the application can run offline.

```powershell
python -m pip install -r requirements.txt
python app.py
```

The server listens on all IPv4 interfaces by default. After starting it over SSH, open `http://<server-ip>:8765/` in your browser using the server's reachable IP address or hostname. Use `--host` to bind to a specific interface address and `--port` to choose a port. Press Ctrl+C to stop a foreground server.

On the first launch with an empty database, the bundled sample appears under **Example Project / SYNTH_LOT01 / SYNTH_W01 / Example Measurements**. Use `python app.py --empty` to skip this import.

## Verify the Sample Wafer

1. Open SYNTH_W01 and select `ND2_SVT_D1_H243_0P65V_Measure`. Use MHz. Set the lower limit to 520 and then to 530. The wafer map should show one failed die at 520 MHz, PID-18 at (−5, −2), and ten failed dies at 530 MHz.
2. Box-select points on either plot. The other plot highlights the corresponding points and the details table shows the selected readings. Hold Ctrl to add points. Use **Clear Selection** to return to all readings. **Show Fails Only** preserves the full probability ranks. **Rank Fails Only** recalculates ranks using just the failed readings.
3. The first import accepts an optional run suffix. To import another sampling run for the same wafer, project, and test type, choose **Add New Run** and enter a unique suffix. To correct a field mapping, choose **Revise Existing Run**. Saved views can still open the revision they reference.
4. Choose **Add Comparison**. The run list opens in the current project. Switch **Project** for a cross-project comparison, or enter keywords such as `E90C68 23` in **Find a run** to match across the lot, wafer, test type and run columns. Select a row and choose a source or saved custom metric for that revision. Once the design, metric definition, and required test conditions are verified, the groups can share limits and a probability axis. Use **Multi-Metric Summary** to identify dies with any out-of-limit result within the selected wafer and run.
5. **Save View** stores the analysis in the database and uses a persistent browser cookie to retrieve personal views. In **Saved Views**, identify a view by name and save time. Choose **Delete** on its row and confirm to remove it. **Export Results** downloads the current detail rows as a long-format CSV or XLSX, with the applied limits, original text, and source cell. XLSX also includes an **Analysis** worksheet.

## P-chart Groups

Select a wafer and a metric, then open **P-chart Groups**. A curve can include several metrics. Each valid reading contributes separately, even when multiple readings come from the same die. Each curve ranks its readings independently. Compatible curves in a group share a measurement axis and a normal probability axis. The legend shows the number of plotted points.

- Filter by name or attribute with a regular expression. For example, `_UL_[01]_DC_` matches UL_0 and UL_1. Check the desired metrics or choose **Select All Matches**, then name and add the curve.
- In **Batch Group Testing Items**, describe which items belong together and how to name them, then choose **Generate Preview** to send the rule to the configured language model. For example, `仅选 Measure 项，按电压分组，同一电压下合并所有 VT，组名用 MEAS_ 加电压值`. Select **All Result Types** if the rule spans several result types. The preview lists every proposed group, its source names and row IDs, and the number of included items. If the model asks for clarification, edit the rule and generate again.
- Choose **Save Custom Metrics** to save the preview for this revision, or **Plot Preview** to display just the proposed curves in one click. Repeating a save reuses identical definitions. A conflicting name stops the whole batch. **Add to Curves** lets you combine the preview with draft curves before plotting. A plot can show up to 20 curves.
- **Save as Custom Metric** adds the curve definition to the catalog for the current wafer, run, and revision. Open **Select Metrics** to choose source or custom metrics. The workspace supports up to 20 independently ranked curves. Use **Delete** next to a custom metric to remove its definition.
- Click × next to any selected metric to remove it from the current analysis. Saved custom metrics remain available in the catalog.
- The default wafer map choice for a composite is **Merge All Member Metrics**. A die is **Fail** if any reading exceeds the limits and **Pass** if every member passes. Other cases show **Unknown**. Editing the limits updates the map. Select an individual member in the dropdown to inspect its values.
- After box-selecting points, click a blank area to clear the selection. Click a selected point to deselect it, or Ctrl-click to add or remove points. The wafer map, P-chart, and details table share the selection.
- On the P-chart, drag the tick-label area of either axis to pan. Double-click an X axis on the P-chart or wafer map to set its minimum, maximum, and tick count. Use **Reset Axis** to restore the default. Adjust **Point Size** to resize the circular markers for all P-chart series. Each series has a distinct color, and failed readings have a red outline.
- **Delete Data** previews either the current run (all revisions) or every run of the current test type on this wafer. Confirm the scope to remove its measurements, custom metrics, and corresponding saved-view groups. Archived files are retained.
- A die measured under multiple PIDs occupies one map cell. Its value color shows the mean of its valid readings. Click the cell to highlight all observations, then use **Observation** to inspect a particular PID.
- Each box has a strip of individual readings. Hover over a reading on either chart to ring the point and its counterpart. The readout below the hovered chart shows Die X, Die Y, value, and test item. Click or box-select readings on either chart to inspect them in the wafer map and details table.
- Use **Hide selected** to exclude selected readings from both distributions. The remaining points keep their original ranks. **Reset axes** on the P-chart restores hidden readings.
- Drag the lower-left P-chart handle to resize the panels. Comparison wafers arrange themselves in rows and columns to fit the available space while keeping their die grids square.


### Connect a local or intranet language model

On the machine running Flask, configure the base URL and the exact model ID served by your OpenAI-compatible chat completions endpoint. The workbench requests JSON mode and retries with ordinary chat if the provider rejects that option. For local Ollama the base URL is `http://127.0.0.1:11434/v1`. For an intranet service use its advertised base URL. [Ollama API compatibility](https://docs.ollama.com/api/openai-compatibility)

```powershell
$env:SILICON_LLM_BASE_URL = "http://127.0.0.1:11434/v1"
(Invoke-RestMethod "$env:SILICON_LLM_BASE_URL/models").data.id
$env:SILICON_LLM_MODEL = "<model ID from your service>"
python app.py
```

If your service requires bearer authentication, set `SILICON_LLM_API_KEY` in the server environment before starting the workbench. The workbench sends the rule and the filtered source metadata (row IDs, names, units and attributes) when you click **Generate Preview**. It validates returned names and member IDs and gives the model one attempt to correct an invalid plan. For context-length errors, narrow the metric filter or increase the context on the model server. Review the memberships in the preview before saving or plotting.

## File Format and Import Preview

Select one or more CSV or XLSX files and enter the project. In **Test Type**, choose a suggestion or type a custom name, then click **Preview File**. Each file represents one wafer. You can specify the worksheet, header row, metric name column, CSV encoding, and delimiter. The importer identifies PID columns by name and retains source coordinates. For workbook formulas it reads the cached result. A formula without a cached result counts as missing.

Attributes can come from a naming template, an explicit column, or a manual override. Each source takes precedence over the preceding one.

| Field | Example |
|---|---|
| Naming Template | `{function}_{vt}_{drive}_{height}_{voltage}_{kind}` |
| Attribute Column Mapping | `{"Cell Name":"cell","Test Speed":"actual_speed"}` |
| Manual Overrides | `{"#12":{"metric":"ring_frequency","kind":"Measure"}}` |

Templates support metric, design, cell, function, vt, drive, height, voltage, kind, actual_speed, temperature, pin, bias, pattern, and mode. Attributes can also carry units or condition codes. Metrics that fail to match a template remain available by source name. Apply manual overrides by full metric name or source row number. Source files are archived by checksum. Frequency values can be converted among Hz, kHz, MHz, and GHz. Other measurements use their source units.

Review the preview, confirm the import, and check its status. The server processes imports in submission order. Users can query published data during an import. After an interruption, the service can resume unfinished tasks using the archived source files. Imported data, mapping settings, and historical revisions are stored in the catalog.

## Local Data and Recovery

By default, the SQLite database, source archives, and snapshot signing key live under `instance/`. Use `SILICON_DATA_DIR` to specify a local data directory and `SILICON_ARCHIVE` for a separate archive directory. On the shared Linux deployment, the archive can point to a dedicated directory on the shared disk. Keep SQLite and its queue lock file on the server's local filesystem.

```powershell
python backup.py D:\SiliconBackups\review-01
```

Use a new backup directory. The command copies a consistent database snapshot, its referenced source files, and the signing key, and verifies source checksums. An `incomplete` marker indicates an unfinished backup. To restore, copy a verified backup to a new location, set `SILICON_DATA_DIR` to that copy, and start the application with its `archive` subdirectory. Verify a source file, a run, a saved view, and an export. To access personal views, keep the original workbench address and browser cookie.

## Development Checks and Shared Deployment

```powershell
python -m unittest -v test_workbench
node --check static/workbench.js
node --check static/actions.js
```

Regression tests use isolated databases and cover sample limits, reruns, revisions, XLSX, cancellation, saved-view deletion, and backup recovery. The local entry point listens on the loopback interface.

Shared deployment can use PostgreSQL through `SILICON_DATABASE_URL` and requires `psycopg[binary]`. Before internal rollout, verify PostgreSQL, a persistent import worker, team identities and permissions, the reverse proxy, archive access, and database backups on the target Linux host. The bundled backup command supports SQLite. Local verification includes importing a roughly 100 MB wide-table file. Validate production DC/AC naming templates, device status codes, and the deployed JMP version using representative files.
