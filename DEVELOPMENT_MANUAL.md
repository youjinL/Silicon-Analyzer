# Silicon Analyzer Software Development Manual

**Review draft v0.4 · 2026-11-28**

This manual is for product owners, test engineers, application developers, and QA. The first release serves an engineering team sharing a database. Multiple engineers can query data and submit imports. The server processes imports in order. The first business acceptance test uses DFT DC or DFT AC. Engineers set metric limits during analysis, and the wafer map updates as the Fail criteria change.

The workbench lets engineers trace distribution tails to individual wafers and dies, verify the test conditions, and hand the same records to JMP. Plot points, database records, and export rows must all resolve to the same source cell.

## 1. Product Scope and Requirements

| Capability | Features | First-release acceptance criteria |
|---|---|---|
| R1 Data intake | Source and manually augmented wide tables, CSV, Excel, batch imports | Preview fields and wafer identity, report parsing conflicts and anomalies, and provide a receipt per file |
| R2 Data management | Project, test type, lot, wafer, run, and metric catalog | Find records by catalog and criteria after restart. Distinguish sources, retests, and revisions |
| R3 Engineering analysis | Normal probability plot (P-chart), wafer map, linked selection, live limit editing | Limit changes update die colors and counts. Selected points trace back to source records |
| R4 Comparison | Compare the same metric across projects, test types, lots, and wafers | Reuse filters, identify condition differences, use shared axes and legends where comparable, and display group sample sizes |
| R5 Data delivery | Export filtered or selected records as CSV/XLSX | Group results by project and plot numeric values in JMP. Confirm that values match the application |

The catalog starts with DV test, DFT Chain Test, DFT DC Test, and DFT AC Test. All four share storage, retrieval, plotting, and export. Validate automated parsing templates with real files for each test type. Choose a DC or AC project that can provide representative files and manually verified results for initial acceptance. Reserve a field for actual Chain Test ATE speed and validate the parsing rules when representative files become available.

## 2. Sample File Contract and Acceptance Baseline

In `example_data.csv`, each row represents a parameter and each PID column represents a device. Locate fields by header and metadata names so the importer can still identify PID columns when preprocessing adds columns or equipment reorders them. DFT DC and DFT AC follow the same general layout with one reading per metric row and die. Use the same wide-table reader, with naming rules configured by project and test type. A metric whose name cannot be parsed can still be selected, evaluated against limits, and plotted by its source name.

| Item | Sample values | Implementation requirement |
|---|---|---|
| Structure | 77 columns and 3,033 rows after the header. The first five columns are Parameter, Tests#, Unit, HighL, and LowL, followed by PID-1 through PID-72 | A PID identifies a device observation within a file. Include source identity for cross-file use |
| Metadata | Nine rows for SBIN, HBIN, DIE_X, DIE_Y, SITE, TIME, TOTAL_TESTS, LOT_ID, and WAFER_ID | Read metadata down each PID column and associate it with every reading in that column |
| Wafer | SYNTH_LOT01 / SYNTH_W01, 72 unique coordinates, with X and Y each ranging from −5 to 4 | Show all 72 measured positions and preserve signed coordinates and empty grid positions |
| Parameters | 3,024 parameters. Simulation, Measure, and Ratio each account for 1,008 rows | Store 72 readings per parameter and 217,728 nonempty values across all three result types |
| Limits and units | 2,016 rows use hz and 1,008 use %. Test numbers and reference limits are empty, as are both BIN rows | Manually set limits for these 72 locations and verify the Fail distribution using A05 |

For end-to-end verification, PID-1 in file row 12, `ND2_SVT_D1_H243_0P65V_Measure`, is at (−2, −5) and has the raw value `529075697.3333333000000` hz. The workbench should show approximately 529.075697 MHz after conversion. Of the 72 readings for this parameter, PID-18 has the minimum and PID-12 has the maximum. Box-select each endpoint and locate its PID on the wafer map and in the export. Obtain the sample's project, test type, and ATE speed from external metadata. The filename, frequency unit, and metric suffix do not establish those fields.

## 3. Import and Manual Mapping

### 3.1 From File Selection to Publication

1. Choose a project and test type and upload each file. Preview the CSV encoding, delimiter, and header. Support UTF-8 with a BOM and allow explicit encoding selection. The first release targets XLSX, with worksheet and header row selection. The preview should identify problems such as missing formula caches and merged headers. Confirm any legacy XLS requirement during format review.
2. Identify the parameter column, PID columns, metadata rows, and manually added attribute columns. Where detection is ambiguous, show sample rows for mapping. Save the mapping as a versioned template for the project and test type. Preview source and augmented workbooks through the same flow. A supplier's one-reading-per-row format can be mapped to Section 4's observation contract once representative files are available.
3. Check lot and wafer identity across valid PID columns. Prompt for missing identifiers and record their source. If one file contains multiple distinct nonempty IDs, block publication, identify the conflicting columns, and ask the user to split the file by wafer. Report status per file in a batch. Preserve readings with missing coordinates for probability plots and report how many cannot be placed on the map.
4. Preview source names, suggested mappings, unresolved and conflicting fields, and affected counts. Engineers may fill in attributes in bulk or store unresolved parameters by source name. Allow source-name searches even when a standard metric is unavailable. Confirm the mapping before matching that metric across projects.
5. Show the source checksum, template revision, field provenance, and expected publication and quarantine counts. Assign a job ID at submission. The designed lifecycle is queueing, parsing, validation, publication, and completion. Keep diagnostics on failure and provide receipts when a job is canceled before publication. Show results per file and support retries for failed files.

### 3.2 Parameter Mapping and Test Conditions

For `ND2_SVT_D1_H243_0P65V_Measure`, the template can propose function=ND2, VT=SVT, drive=D1, height_code=H243, voltage=0.65 V, and kind=Measure. An engineer confirms the interpretation before publishing the template. Keep H243 as a code. If physical height is needed, add a value, unit, and conversion reference. Store design, ring cell, cell name, and function separately and allow missing fields.

| Test type | Information to obtain from the test owner | Purpose |
|---|---|---|
| DFT DC | Measurement item, pin or power domain, bias or forcing condition, range, unit, and temperature where applicable | Distinguish readings with the same parameter name taken at different pins or biases |
| DFT AC | Path or pattern, operating mode, timing, actual frequency or period, voltage, and temperature | Distinguish the applied test frequency from a measured frequency or delay |
| DFT Chain | Chain or design, cell attributes, pattern, ATE set speed and actual speed with units | Hold actual speed constant or group explicitly by speed in cross-generation comparisons |
| DV | Design or ring, cell attributes, conditions, measured/simulation/ratio result type, and simulation reference | Plot absolute values and supplied ratios separately and trace each result to its source |

Use confirmed manual overrides first, mapped explicit columns second, and candidates parsed from source names by published templates third. Show conflicting values and record the rationale for the chosen value. Conditions may come from the file, worksheet, parameter row, or individual observation. Preserve that level of provenance when local values override defaults. Store unknown speeds as missing and make them filterable. A template trial should show the match rate, ambiguous matches, and unmatched values. Template changes create new versions. Reparse historical data by previewing the effects and explicitly publishing a new revision.

### 3.3 Exceptions and Retests

Trace duplicate PID headers, indeterminate orientation, row-width mismatches, and reversed limits to their source worksheet, row, and column. Block publication on ambiguous structure. Report invalid values, infinity, and equipment-specific codes with original text and the reason. Distinguish blanks from zero. Keep PID alignment when a reading is invalid. Reconcile valid, missing, and invalid counts across preview, storage, and export.

Project, LOT_ID, and WAFER_ID identify a physical wafer. The same coordinates may be sampled repeatedly. The first run for a wafer and test type can use a custom suffix or a blank suffix. The preview lists existing runs. For resampling, the user enters a unique nonempty suffix such as R2. Show the run on the catalog, plots, filters, and exports. Keep the original WAFER_ID in its own field.

A network retry reuses the original submission key and returns the original receipt. When importing an existing wafer and test type, users can review prior records or choose **Add New Run** with a new suffix. To correct mappings for the same sampling run, use **Revise Existing Run** to publish a revision. Identical files may be registered as separate runs with distinct suffixes. Enforce uniqueness by wafer, test type, and suffix, and recheck it when publishing. On conflict, preserve the preview and ask for another suffix. Default to the latest verifiable run and allow side-by-side comparison. Use verified test time or a user-confirmed order for sampling chronology.

## 4. Shared Architecture and Database

### 4.1 Deployment and Modules

Running `python app.py` starts the web server and import worker in one process, using SQLite by default. The server listens on all IPv4 interfaces on port 8765. After starting it over SSH, open `http://<server-ip>:8765/` in a browser. Use `--host` and `--port` to change the listener.

The proposed internal deployment uses a browser client, a Python application service, a separate import worker, PostgreSQL, and server-side storage for source files. Each client accesses the same published data through the service. The workbench uses Plotly. Verify deployment permissions, supported browsers, dependency installation, and backup locations on the internal network. The team has a nominal 3 TB shared Linux disk intended for source archives. Verify available space, service account access, the application and database hosts, and the backup location.

The service covers imports, the catalog and dictionaries, filtered queries, statistical plotting, and exports. The browser handles display and interaction. Server-side logic supplies unit conversion, status calculation, filtering, probability positions, and export data. A database-associated lock limits processing to one import writer, and other submissions wait in a persistent queue. Ordinary queries read published versions. On restart, reconcile receipts and staging records. Completed jobs return their original results and unpublished jobs can be retried safely.

### 4.2 Logical Tables and Constraints

| Entity | Granularity and key fields | Constraints and relationships |
|---|---|---|
| Project, TestType, Lot, Wafer | Project code, test type, source lot ID, source wafer ID | A lot is unique within its project and a wafer within its lot. A physical wafer may have several test types |
| SourceFile, ImportJob | Content checksum, original filename, archive location, job ID, submitter, state, receipt | Identical source content can be referenced multiple times. Receipts include counts, mapping revision, and issue locations |
| TestRun, Revision | Wafer, test type, run ID, user suffix, confirmed sampling order or test time, revision, source job | The first run may have a blank or custom suffix. Retest suffixes are unique within that scope. Each run has one current revision |
| Die, DeviceObservation | Wafer plus X/Y, revision plus worksheet and PID or column, site, BIN, die_id | Complete coordinates identify a physical die within a wafer, with multiple observations allowed |
| Metric, Alias, Template | Standard metric ID, quantity, result type, canonical unit, project alias, template and version | The same source name can represent different metrics under different test types or conditions. Trace manual approvals |
| ParameterRow, Condition | Revision, worksheet, source row, original name, test number, metric, attributes, conditions, source unit, optional source reference limits | Store same-name rows separately. Use typed fields for common filters and retain type and unit for extensions |
| Measurement | Observation ID, parameter row ID, source cell, raw text, canonical value, quality, optional equipment status, observation-level conditions | The observation and source parameter row identify one wide-table value. Compare limits and readings in the same unit |
| AnalysisView, ExportJob | Group filters, data revisions, mapping versions, per-metric limits and units, rule version, selection, export user and time | Preserve analysis settings and use the referenced data and rules when reopening or exporting historical views |

Generate the catalog tree by project, test type, lot, wafer, and run. Locate archived files by checksum and store their paths in the database. A renamed project need not move archive files. Index wafer and test type, metric and common conditions, and parameter row and observation. Use actual query plans to decide whether to partition.

Write incoming files to a temporary path, verify the checksum, and archive the file atomically. Publish records, current revision pointers, and receipts in a database transaction. Staging records are visible only to the job. Roll back failed publication and periodically clean up unreferenced staging files. Back up the database, templates, and referenced sources. After restoring to a clean environment, verify checksums and sample counts and rerun a saved comparison. Several engineers may query and import. Authorize and log template publication, historical revision, and recovery separately.

## 5. Analysis Rules and Interaction

### 5.1 Filters and Individual Results

Select datasets in the catalog. Filter by project, test type, lot, wafer, run, design or cell, function, VT, drive, height, metric, result type, condition range, and status. Take the union within a field and the intersection across fields. Allow users to select unknown values. Display counts for valid readings, dies with coordinates, invalid readings, and unknown status. If a query is empty, preserve the filters and indicate which step reduced the count to zero.

Show the selected metric's lower limit, upper limit, and unit next to the wafer map. Engineers can set either limit or both. Apply valid edits automatically to the current wafer, metric, and run, updating die colors, Pass/Fail/Unknown counts, and details. **Show Fails Only** filters the map, details, P-chart, and box plot to failed readings. The P-chart keeps their original ranks and marks failures with a red outline. **Rank Fails Only** recalculates probability ranks for failures. Keep map zoom and position so new outliers remain easy to spot. Display the file's LowL and HighL as reference values where available. The current view's manual limits determine the result.

Use inclusive bounds. A valid reading below the lower limit or above the upper limit is Fail. A valid reading within all configured bounds is Pass. Compare unrounded values in the same unit. When both limits are blank, the result is Unknown. Missing or invalid readings also yield Unknown and should carry a reason. If the lower limit exceeds the upper limit or the input is invalid, show an inline message and keep the last valid map. Show only the most recent valid evaluation during rapid edits.

New analyses start with blank limits. Reopening a view restores per-group limits and synchronization settings. Engineers can independently experiment with limits on the same wafer. Saving or exporting fixes the rules in use. For **Multi-Metric Summary**, evaluate each metric in its own unit and against its own limits, then aggregate by die. Any Fail makes the die Fail. All members must pass for the die to pass. Include missing results as Unknown. Show failed reading and distinct failed die counts. Select a die to inspect the out-of-limit readings.

### 5.2 P-chart

Fix each group's metric, unit, result type, and run scope, then stably sort finite readings in ascending order. The horizontal coordinate is the measured value. The vertical coordinate is z = Φ⁻¹((i − 0.5)/n), where rank i starts at 1 and Φ is the standard normal cumulative distribution function. Label the vertical axis at the corresponding cumulative probabilities, such as 1%, 10%, 50%, 90%, and 99%. Keep all tied observations and break ties by stable record ID. A single reading appears at the median probability. A constant group has identical horizontal coordinates. Neither case needs a fitted line. The horizontal axis shows the unit. The legend shows the series name and plotted count.

Hovering over a reading on the P-chart or box plot draws a ring around that point and its visible counterpart on the other chart. The readout below the hovered chart shows Die X, Die Y, the plotted value and unit, and the source metric name. The rings follow the pointer between readings and clear when hover ends. Hover preserves the other points’ colors, the current selection, and the probability ranks.

For readings of 10, 20, and 30, the cumulative plotting positions are 1/6, 1/2, and 5/6. Approximate linearity helps assess agreement with a normal model. For departures in the tails, inspect test conditions and die locations. Use the same formula and axis orientation to check results in JMP. [NIST Engineering Statistics Handbook](https://www.itl.nist.gov/div898/handbook/eda/section3/normprpl.htm)

### 5.3 Wafer Map and Linked Selection

The **P-chart Groups** filters metric names and attributes by regular expression within the current wafer and run. Each curve pools the selected members' valid raw readings, converts them to a common unit, and ranks them independently using Section 5.2. Multiple readings from one die contribute separately. The legend shows the curve name and plotted count. Details and exports preserve the curve, source metric, and source cell. Saved views record the curve's member source rows.

Save a curve as a custom metric for the current wafer, run, and revision. **Select Metrics** can mix source and custom metrics up to a total of 20. Use × next to a selected metric to remove it from the analysis. **Add Comparison** lists source and saved custom metrics for the target run and revision.

The map dropdown starts with **Merge All Member Metrics** for a composite. Evaluate each reading for the die against the current group's limits. Any Fail makes the die Fail. The die passes when every member has a result and all pass. Other cases show Unknown. Each composite is evaluated independently. Hover over a merged die to see its coordinates, status, number of members present, total member count, and failed reading count below the map. Select an individual member to inspect its measured values.

Plot an integer Die X and Die Y grid with equal scale, X increasing rightward, and Y increasing upward. Use the original DIE_X/DIE_Y. Lots and machines share an orientation, allowing direct identification of edge dies. Value mode uses a continuous color scale. Status mode uses fixed categories for Pass, Fail, and Unknown. Distinguish empty grid positions from measured positions with missing values. Each map fixes the wafer and run. Value mode uses one metric and status mode can aggregate multiple metrics. Show counts and details for repeated observations at one position. Numeric coloring requires a selected run or an explicit aggregation.

Box selection on the P-chart yields observation IDs. Highlight corresponding wafer and die positions and show counts for selected readings, distinct dies, and readings without coordinates. Selecting dies on the map highlights matching records from the current query and wafer. **Analyze Selection** recalculates ranks and statistics. Clearing the selection restores the full dataset. Filter changes remove selections outside the new results and update counts. Responses carry a query version so stale results cannot overwrite newer plots. Large datasets may use representative points within the viewport. Use full data for tails, selection, and export, and show displayed and total counts.

### 5.4 Cross-Project and Cross-Test Comparisons

Groups covering the same design or cell, metric, result type, and test conditions can synchronize manual limits. Changing a linked group's limits converts them into equivalent units and updates every linked wafer map and count. Engineers can turn off **Sync Limits** for independent editing. Show the limits, unit, and synchronization status per group. Record the applied rules in saved views and exports.

Configure comparison groups individually. Resolve standard metrics and approved design or cell mappings before checking result type, dimension, unit, bias, voltage, temperature, actual ATE speed, run, and test definition. A template specifies required matches, grouping variables, and its scope. Convert limits and readings together when units are compatible. Plot incompatible definitions or dimensions separately with an explanation. If required conditions are unknown, show the groups side by side with independent limits and identify missing fields. Engineers can identify a known difference as the study variable in the legend while keeping the other required conditions fixed.

For example, compare the measured frequency of the same ring cell in N3C and N4C DFT Chain Test at verified actual speed and voltage. Show matched metrics and exclusion counts for both groups before overlaying P-charts and displaying separate wafer maps. Use a common measurement axis and unit for absolute differences. Compare shape using group-specific ranks on the same probability scale. Bind colors to the comparison item and distinguish groups by line or marker style. Maps share a numeric color scale, coordinate extent, and orientation. Show wafer, die, and reading counts, the median, tail quantiles, and range. Give observations equal weight when pooling wafers. Preserve each group's name and conditions if it has no results.

## 6. Query and Export Contracts

| Operation | Inputs | Output and consistency |
|---|---|---|
| Preview import | File, worksheet, project, test type, template, overrides | File fingerprint, mappings, samples, error locations, counts, preview version |
| Submit or inspect a job | Preview version and submission key, or job ID for status | Queue state, progress, receipt. Refresh the preview if the file or template changes |
| Analyze or edit limits | Datasets and filters, metric IDs, lower and upper limits, units, rule version, comparison conditions, run scope | Immutable snapshot, data revisions, effective rule version, status and counts from the same response |
| Get plots or details | Snapshot, view, wafer or selected records | P-chart, map, and paginated details share group IDs. Details include records without coordinates |
| Export | Displayed snapshot, all matching or only selected records, columns, format | Show **Updating…** and wait for current results. Bind the download to the displayed data, limits, and selection |

The default export is a long table with one observation per row. Stable columns include project, test_type, lot_id, wafer_id, run_postfix, run_id, revision_id, pid, die_x, die_y, raw_parameter, metric, result_kind, value, unit, low_limit, high_limit, status, record_id, source_file, source_sheet, and source_cell. Limits and status reflect the rules active at export time and use the same unit as value. Include cell attributes and conditions for the selected tests. Preserve the original text when needed to verify high-precision values.

CSV uses UTF-8, correct quoting for commas and line breaks, a decimal point, and empty fields for missing values. XLSX stores identifiers and raw text as text and analysis values as numbers. Data and analysis settings use separate worksheets. If Excel's row limit is exceeded, split records across sheets with counts or use CSV. Verify row counts before offering a temporary export for download. JMP acceptance covers leading zeros, numeric types, units, Unicode text, missing values, and group statistics.

## 7. Implementation and Release Acceptance

### 7.1 Development Sequence

| Stage | Owners and dependencies | Review deliverables and exit criteria |
|---|---|---|
| M0 Specification | Product owner, DC/AC test owners, IT | Agree on initial tests, representative files, field dictionary, boundary rules, deployment, and capacity. Walk one passing and one failing reading through the workflow and record open decisions |
| M1 Import and storage | Data development, after M0 identity and field definitions | Versioned schema, CSV/XLSX adapters, template previews, persistent queue, and receipts. Pass sample and failed-job retry tests |
| M2 Single-wafer analysis | Analysis and frontend, after stable observation IDs | Catalog, filters, live limits and map updates, linked plots and source details. Recompute and match signed-off DC/AC results |
| M3 Comparison and export | Analysis, frontend, and test engineering, after the comparison dictionary | Two-group reports, shared axes and color scales, CSV/XLSX, and JMP checks. Explain each group's exclusions |
| M4 Internal pilot and release | QA, IT, test owners | Clean deployment, concurrent queries and queued imports, capacity tests, backup recovery, and pilot sign-off. Record release, upgrade, and rollback procedures |

Estimate the schedule once M0 identifies the real input files, team capacity, and database environment. Run one production file from import to export before adding test-specific templates. Include an anonymized regression sample, expected parsing, and version differences with each template release. Version schema migrations. Back up and rehearse on a copy before upgrading, and match database and application versions on rollback.

### 7.2 Minimum Acceptance Suite

| Case | Procedure | Expected result |
|---|---|---|
| A01 Sample import (R1/R2) | Import the sample, then retry with the same submission key | One wafer, 72 positions, 3,024 parameter rows, and 217,728 readings. The retry returns the same receipt and totals |
| A01b Same-wafer retest (R1/R2) | Add a run with the same file. Try a blank suffix, an existing suffix, and an unused R2 | Only an eligible suffix publishes. The runs share a wafer and dies and can be queried, compared, and exported separately. Retrying the R2 job creates no third run |
| A02 Mapping (R1) | Convert the sample to XLSX, add a cell column, and create a naming conflict | The explicit column maps correctly. The conflict identifies its parameter. Confirmed fields and template revisions can be traced, and readings match CSV |
| A03 Error recovery (R1/R2) | Add a second wafer ID. In a separate import, interrupt publication | The identity conflict identifies the PID. Recovery shows a complete prior or new version without duplicate rows |
| A04 Concurrency (R2) | Two users submit different files while a third queries | Imports publish in order. Queries see complete published revisions. Reproduce older snapshots and exports |
| A05 Live limits (R3) | For the metric and 72 dies in Section 2, enter lower limits of 520 and 530 MHz with the upper limit blank, then clear the lower limit | Failed dies rise from 1 to 10. At 520 MHz only PID-18 (−5, −2) fails. Clearing the limit yields 72 Unknown. Map, counts, filtered details, and exports agree |
| A05b Boundaries and isolation (R3) | Two users analyze the same wafer with different limits. Try endpoint equality, invalid input, rapid edits, and Hz/MHz conversion | Equality passes. Views stay independent, invalid input shows a message, and the latest valid edit controls results. Verify with manually assigned limits on the first DC or AC dataset |
| A06 Linked selection (R3) | Box-select the minimum in Section 2. Then select PID-1 on the map | The first selection resolves to PID-18 and the second to about 529.075697 MHz. Highlighting retains the original ranks of all 72 points |
| A06a Hover feedback (R3) | Move the pointer between two P-chart readings, then off the plot. Repeat after changing **Point Size** and with a selection active | A ring follows the hovered marker and its matching box-plot reading. The readout identifies the reading. Other points keep their appearance, the selection persists, and both rings clear on exit |
| A06b Status and ranking (R3) | Compare the full plot with **Rank Fails Only** after finding ten Fails. In a multi-metric view, make one die fail both metrics and another have one Pass and one missing reading | The full plot keeps 72 ranks and highlights ten readings. The subset ranks ten. The summary has two failed readings, one failed die, and one Unknown die |
| A06c P-chart Groups (R3) | In example_data_DC.csv, select and name six VT groups and then use a regular expression to select indices 0 and 1. In example_data.csv, pool ND2 Measure rows | Six curves share a probability axis, each with 288 points for all members or 144 with indices 0 and 1. FULL can be separate. The ND2 Measure curve has 144 metrics and 10,368 points |
| A07 Comparison (R4) | Compare two known equivalent records in Hz and MHz. Add a group with unknown conditions and another with incompatible dimensions | Comparable groups share units and axes. Identify missing conditions, plot incompatible dimensions separately, and keep identical coordinates on different wafers distinct |
| A07b Linked limits (R3/R4) | Compare two wafers with the same cell, metric, and conditions. Change A from 520 to 530 MHz. Unlink B and set it to 520 MHz | Both initially update to 530 MHz. A then uses 530 MHz and B uses 520 MHz. The exports match the displayed limits and results |
| A08 Export (R5) | Export all readings, selected readings, and readings with missing values. Refilter in JMP | Counts, identifiers, minima, and medians match the application. Source cells are traceable |
| A08b Refresh and snapshots (R3/R5) | Set the lower limit to 530 MHz and simulate a stale response. Try to export during and after refresh. Save and reopen the analysis | Refresh shows **Updating…**. Export after refresh yields ten failed readings with the 530 MHz limit. A saved view restores the limit and a new analysis has blank limits |
| A09 Restore (R2/R5) | Restore into a clean database. Open and re-export a historical analysis | Checksums, record IDs, groups, counts, and historical rules agree |

Plan for files of about 100 MB, more than 70 dies per wafer, fewer than ten wafer imports per day, and fewer than ten concurrent readers. At nine 100 MB wafers daily for 365 days, source files alone total about 329 GB per year. Account separately for the database, indexes, temporary files, and backups. Estimate retention from the team's usable quota on the 3 TB disk and measured growth.

Reconcile the bundled samples first. Then test upload, parsing, cancellation, and retry with a roughly 100 MB file in the same wide-table layout. Measure initial plot and filter latency, limit response, peak memory, and disk growth with one reader, nine readers, and nine readers during an import. For historical data, start with 100 sample-sized wafers, about 21.77 million observations. Measure limit latency from the last valid edit through the map, legend, and count updates. Candidate P95 targets are one second for typical single-wafer limit edits and two seconds for common indexed queries. Calibrate with target hardware and real workloads.

## 8. Confirmed Rules and Outstanding Verification

| Status | Business decision or implementation check | Deliverable |
|---|---|---|
| Confirmed | Multiple engineers can submit and query while imports run in order. Initial acceptance uses DFT DC or AC. Manual limits drive live Fail status and map updates | Deployment, queue, analysis rules, and acceptance cases |
| Confirmed | DC and AC share a metric-by-die layout with test-specific names. Users supply retest suffixes. Lots and machines share wafer orientation | Wide-table templates, run uniqueness, coordinate tests, and retest checks |
| Confirmed | Inclusive and one-sided limits, full-distribution highlighting and subset ranking, per-run views, multi-metric die summaries, saved limits, export after refresh, comparability rules, and long-format JMP export | Sections 5 and 6 and cases A05 through A08b |
| Template verification | Check aliases, units, required conditions, and device codes using representative DC/AC metrics. Verify the actual ATE speed source when Chain samples are available | Test-specific template versions, manual checks, and expected output |
| Deployment verification | Test the reported file and concurrency scale. Verify server host and account, usable share quota, backup location, and retention | Deployment records, measured results, and recovery rehearsal |

Test owners verify real metric mappings. Engineers check same-wafer retests, linked plots, and JMP exports. IT checks deployment and recovery. Record measured outcomes alongside the related acceptance decisions.

STDF Viewer illustrates a wafer map that opens device details and provides Excel reports. Silicon Analyzer's CSV/XLSX mapping, shared database, and cross-project comparisons follow the contracts above. [STDF Viewer project](https://github.com/noonchen/STDF-Viewer)
