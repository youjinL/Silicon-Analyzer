# Silicon Analyzer 第一阶段升级与合并指南

2026-12-13 · 基线 `8725a0d824f7230d6847a96832093025b86ef613` · 分析规则版本 2

本版保留第一阶段清单中的 11 项改进，已移除 Die Inspector 侧栏、工具栏入口和专用查询接口。点击晶圆图上的 Die 直接联动图表与明细，仍可按选区导出。保留 Flask、Plotly、离线运行方式和现有数据库表结构。无需增加运行时依赖，无需重建数据库，也无需重新导入已正确标注单位的数据。

## 一、在公司版本合并

根据公司仓库进度选择补丁。

- 尚未合并第一阶段时，使用下方完整补丁，已包含 Add Comparison 轻量版和本次删除。
- 已合并轻量版（完整补丁 SHA-256 前 12 位为 `0abb7bc34282`）时，只使用 `Silicon-Analyzer-remove-inspector.patch`，将下方命令中的补丁文件名替换为该名称。涉及 `app.py`、`templates/index.html`、`static/analysis-tools.js`、`static/selection.js`、`static/workbench.js`、`static/workspace.css`、`test_workbench.py` 和本文档。
- 已合并最初的第一阶段（补丁 SHA-256 前 12 位为 `a82b090a8935`）时，先应用 `Silicon-Analyzer-comparison-lite.patch`，再应用 `Silicon-Analyzer-remove-inspector.patch`。每次先用 `git apply --check` 验证，回退时顺序相反。

在公司仓库根目录执行以下命令。示例假定补丁放在仓库的上一级目录。

```powershell
git status --short
git rev-parse HEAD
git switch -c codex/silicon-phase1
git apply --stat ../Silicon-Analyzer-phase1.patch
git apply --check ../Silicon-Analyzer-phase1.patch
git apply ../Silicon-Analyzer-phase1.patch
git status --short
git diff --check
```

- 先确认工作区干净。若 `--check` 失败，停止直接应用。公司分支有独立改动且本地有对应 Git 基线对象时，可在干净集成分支使用 `git apply --3way ../Silicon-Analyzer-phase1.patch`。这会更新暂存区，冲突需要逐个检查。不要对已经成功应用的补丁重复执行。
- 完整补丁包含下表全部 16 个文件，含本文档。若采用文件复制方式，按表合并。不能只复制 JS 和模板。普通 `git diff` 不包含未跟踪文件，提交前用 `git status --short` 核对新增文件。
- 不复制 `instance/`、原始数据归档、签名密钥或任何本机环境变量。
- 使用原有服务方式重启应用，浏览器强制刷新，避免旧 JS 与新版模板混用。公司版本若对资源做打包或静态缓存，请同步更新资源清单与缓存版本。
- 正式替换前保留公司现有版本和数据备份。验证通过后建议将第一阶段独立提交，便于后续通过 `git revert <集成提交号>` 回退。若尚未提交且应用后没有其他改动，可先检查 `git apply --reverse --check ../Silicon-Analyzer-phase1.patch`，通过后再执行 `git apply --reverse ../Silicon-Analyzer-phase1.patch`。代码回退不会撤销试运行期间新增的数据或视图。

### 文件清单与冲突处理

| 文件 | 类型 | 合并重点 |
|---|---|---|
| `engineering_units.py` | 新增 | 单位注册表、合法别名、乘法与温度偏移 |
| `ingest.py` | 修改 | unit_map、重名检测、保留原始单位 |
| `analysis_service.py` | 修改 | 组合完整性、质量原因、规格裕量、联动校验 |
| `app.py` | 修改 | 单位注册表注入、稳定导出、删除后的视图处理 |
| `templates/index.html` | 修改 | 控件 ID、脚本顺序、统计栏、比较摘要与折叠详情 |
| `static/workspace.css` | 新增 | 继承原 workbench.css，在其之后加载 |
| `static/analysis-tools.js` | 新增 | 精确限值转换、统计、范围、历史、色标 |
| `static/workbench.js` | 修改 | 主状态、绘图、刷新保护、成员汇总和规格线 |
| `static/actions.js` | 修改 | 比较核验、导入、导出、保存及恢复 |
| `static/chart-controls.js` | 修改 | 分开恢复隐藏点与重置坐标轴 |
| `static/selection.js` | 修改 | 选区变更写入撤销历史 |
| `static/curves.js` | 修改 | 分组后的分布模式初始化 |
| `static/metric-library.js` | 修改 | 重名源行标识、变更后清理比较标志 |
| `test_workbench.py` | 修改 | 服务端回归测试 |
| `test_analysis_ui.js` | 新增 | Node 前端逻辑回归测试，无 npm 依赖 |
| `upgrade.md` | 新增 | 合并、验收、兼容和回退说明 |

保留模板中各个脚本的 defer 顺序。先加载 Plotly，再加载 workbench、selection、chart-controls、curves、metric-library、analysis-tools，最后加载 actions。单位定义来自模板中的 `unitRegistry` JSON，避免两套单位表漂移。

## 二、11 项改动及判定口径（沿用原清单编号）

| 序号 | 改动 | 验收要点 |
|---|---|---|
| 1 | 修正组合 Pass 判定 | 同一 Revision 按坐标聚合。任一 Fail 优先。全部必要的组和成员都出现且每条都通过才为 Pass。缺少成员、无效值或未设限为 Unknown。合并图和多指标汇总使用同一后端函数 |
| 2 | 固定 CSV / XLSX 核心列 | 交换普通指标与组合曲线的顺序，curve、group_id、group_name 和来源字段始终存在。普通指标 curve 留空。扩展属性按名称排序追加 |
| 3 | 工程单位 | 频率、电压、电流、时间、功率、电阻、比率和温度。保留前缀大小写，识别 u、µ、μ，温度支持 °C 与 K。原始文本不改写 |
| 4 | 重名与条件校验 | 预览报告重名数量，指标列表按源行区分。Add Comparison 默认显示一行结论，View details 只列差异、缺失项和需核对的源行。单位缺失、未映射或量纲不兼容时提示具体原因并隐藏 Sync Limits，仍可独立添加 |
| 5 | 明确分析和导出范围 | Distribution 三种模式，独立恢复隐藏点。导出选择器显示每种范围行数，零行、计算中或输入错误时禁止导出 |
| 6 | 区分 Unknown 原因 | 保留旧 status 枚举。quality 区分 Valid、Missing、Invalid，reason 标明空白、非法数字或未设限。组级另有成员缺失原因 |
| 7 | 首屏重排 | 紧凑路径与工具栏、可折叠目录、删除移入 Manage data。窄屏初始收起目录并堆叠图表 |
| 8 | 常驻统计栏 | 当前组或当前 Revision 汇总显示有坐标的 Die 数、Pass、Fail、Unknown 及已判定通过率。状态按钮选中相应 Die 的读数。全组失败读数单独列出 |
| 9 | 规格线与色标 | 概率图提供 LSL / USL 标签，箱线图按行显示规格线。测量图显示数值色阶，独立组分别标定，状态图显示分类图例 |
| 10 | 多图布局 | 独立概率分面保留最小宽度并局部滚动。晶圆图、概率图、箱线图分别支持最大化与恢复。Esc 可退出 |
| 12 | Undo / Redo | 按钮及 Ctrl+Z、Ctrl+Y、Ctrl+Shift+Z。最多 40 步，覆盖分析配置、指标、分布模式、选区、隐藏、子集、单位、点大小、图例及导出范围。输入框保留原生快捷键 |

### 统计和导出约定

- Yield 为当前统计范围中 `Pass / (Pass + Fail)`。没有已判定 Die 时显示破折号。Unknown、无坐标读数不进入分母。只显示失效或隐藏异常点不改变此总体。Analyze Selection 建立新子集后重新计算。
- 同坐标多 PID 仍保留独立测量记录。数值地图用有效读数均值着色。组合指标浏览单个成员时，顶部统计仍指整个活动组。多指标 Summary 按当前 Revision 汇总。相同源记录出现在多组时导出保留每组各自的行，使用 `group_id + record_id` 区分。
- 三种 Distribution 模式依次为全量高亮、只显示失效且保留原始排名、只显示失效并重新排名。后两种都过滤明细和地图。隐藏仅影响概率图及箱线图，使用 Show hidden 恢复。Reset axes 只重置坐标轴。
- 导出范围 Details 为过滤后与选区的交集，无选区则为过滤后的全部明细。Selected 为完整选区。Plotted 为参与分布绘制且未隐藏的有效读数，不受缩放窗口影响。Filtered 为分布模式筛选后的记录。Failed 为全部失败读数。Hidden 为已隐藏记录。Analysis dataset 为当前分析全集，在子集内导出时只含该子集。选择范围不会因结果为空自动扩大。
- 新导出按列名读取。核心列新增 `group_id`、`group_name`、`curve`、`rownum`、`original_unit`、`source_unit`、`quality`、`reason`、`group_die_status`、`group_die_reason`、`margin`、`rank`、`probability`、`comparison`、`rank_basis`、`subset_active`、`export_scope` 和 `rule_version` 等。XLSX 仍有 Measurements 和 Analysis 两张工作表。旧 JMP 脚本若依赖固定列位置，需要更新。

## 三、兼容性与接口

1. 旧 Saved Views 通过原有 Cookie 取得。旧的 rerank 模式会迁移到只显示失败并重排。旧版自动匹配记录不视为人工确认，读取时解除联动。新视图保存活动组、隐藏 ID、选区、分布模式及导出范围等。历史撤销栈只在本页内存保留，刷新页面、导入或删除后重载目录会清空。撤销不操作数据库，也不覆盖 Plotly 的缩放或面板尺寸。
2. 单位符号大小写敏感。示例 `hz` 映射为 Hz，`mHz` 与 `MHz` 不同。未识别符号仅保留原值，不自动换算。导入高级选项 Source unit mapping 对应 `options.unit_map`。仅在明确原始数字是伏特时使用 `{"vol.":"V"}`。映射仅改单位解释，不改变数值。旧文件要修正映射时可发布新 Revision。
3. `POST /api/analyze` 返回每组 dies 和跨组 dies。比较组如声明 matched 或 linked，必须明确传入 `matched: true` 和 `verification: "Engineer verified"`，并且单位可换算。联动限值换算后必须相同。这是分析参数校验，不具备身份审计效力。
4. `POST /api/export` 保留 snapshot、ids、group_ids。新客户端同时提交 scope 和分组记录 ID。依赖选区、隐藏或筛选的范围需要传入记录 ID。旧脚本仍可只发送 snapshot 导出全部。
5. 未启用新的用户认证、权限、软删除或分布式任务服务。共享部署仍需由公司环境进行项目授权、数据备份和访问控制。默认启动监听策略未改变。

## 四、回归与验收

在仓库根目录执行。Python 3.11+，前端测试建议 Node 20+，测试进程会调用 PATH 中的 python。

```powershell
python -B -m unittest -v test_workbench
node --test test_analysis_ui.js
Get-ChildItem static/*.js | ForEach-Object { node --check $_.FullName }
```

独立试运行可使用一个新的 PowerShell 窗口，以下环境变量只影响当前窗口及其子进程。测试结束后关闭窗口。不要把测试目录设成生产目录。

```powershell
$env:SILICON_DATA_DIR = Join-Path $env:TEMP ("silicon-qa-" + [guid]::NewGuid())
$env:SILICON_ARCHIVE = Join-Path $env:SILICON_DATA_DIR "archive"
$env:SILICON_DATABASE_URL = ""
python -B app.py --host 127.0.0.1 --port 8766
```

打开 `http://127.0.0.1:8766/` 后建议逐项核验。

1. 默认样例 SYNTH_W01 第 12 行，LSL 520 MHz 得 71 Pass、1 Fail。改 530 MHz 得 62 Pass、10 Fail、86.11%。切换 GHz 得 0.53，判定不变。
2. 点击 (-5,-2) 对应 PID-18，源单元格 W12，约 519.11547 MHz。检查概率图、箱线图及明细联动，确认没有侧栏弹出，选区导出范围为 1 条。
3. 530 MHz 下两种仅失效模式分别显示 10 plotted / 72 ranked 和 10 plotted / 10 ranked。改为 510 MHz 应提示无失败。输入非法值应保留上一结果并禁止导出。
4. 全量模式隐藏一个点，预期 Plotted 71、Details 72、Hidden 1，撤销恢复选区，重做恢复隐藏。保存视图后重新打开，检查限值、选区或隐藏点及导出范围。
5. RT 样例按原始单位导入，确认 79 个 PID、72 个不同坐标、228 个重名名称。比较第 15 和 18 行，观察源行提示及独立分面。未核实 vol. 含义时不联动。
6. 组合指标只选中部分通过成员应为 Unknown。交换普通指标和组合曲线的顺序，核对 CSV、XLSX 两种导出的列名、来源和数量。

### Add Comparison 轻量版验收

1. 选择测试类型、定义、设计和必需条件一致的两个指标。单位可换算时显示 `✓ Compatible`，无详情入口。只有工程师核实后主动勾选 `Sync Limits` 才会同步限值。已有同步组时沿用该组的单位与限值，其他独立组的限值保持原值。尚无同步组时以基准 A 为准。
2. 在默认样例第 12 行打开比较，选择第 15 行。展开 `View details` 核对定义、电压差异及缺失字段。切换指标后详情自动收起，勾选清空。
3. 选择第 13 行百分比指标，预期显示 `Separate panels · Different units`，隐藏同步框。点击 `Add to Analysis` 可以独立添加。对于未映射的 RT 样例，提示包含 `Unmapped unit (vol.)`，重名时展开可查看源行。

本地验证使用隔离 SQLite、随附样例及合成边界数据。15 项 Python 回归和 6 项 Node 逻辑测试通过。浏览器检查覆盖 1265×712、390×844、限值修改、重排、隐藏、撤销重做、保存恢复、重复名称比较及独立放大。轻量版另在 1265×712 下检查详情展开、切换重置、独立添加和未映射单位提示。移除侧栏后在 1265×712 下复测了单颗 Die 选择、明细与导出计数、撤销和 Esc 退出最大化，原侧栏查询接口返回 404。Node 测试使用模拟控件，不替代浏览器测试。公司 PostgreSQL、生产测试程序、JMP 脚本和多人并发性能仍需在目标环境验证。
