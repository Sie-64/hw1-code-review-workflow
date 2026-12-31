const at = id => document.getElementById(id);
const key = "review-studio.history.v1";
const select = at("runSelect"), before = at("before"), after = at("after");
let records = [], active;
try {
  const saved = JSON.parse(localStorage.getItem(key) || "[]");
  if (Array.isArray(saved)) records = saved.filter(r => r?.versions?.length).slice(0, 10);
} catch { at("storageNote").textContent = "无法读取本地历史，本次仅在内存中展示。"; }

function row(parent, tag, text, css = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = css;
  parent.append(element);
  return element;
}

function checks(parent, report) {
  for (const item of report?.tests ?? []) {
    const line = row(parent, "div", (item.passed ? "✓ " : "× ") + item.name + " " + item.error,
      "checkRow " + (item.passed ? "passTest" : "failTest"));
    row(line, "code", item.expression);
  }
}

export function begin(requirement) {
  active = { started: Date.now(), requirement, versions: [] };
  at("testResults").replaceChildren();
  at("route").replaceChildren();
  row(at("route"), "span", "生成初版");
}

export function track(event) {
  if (!active) return;
  const { type, node, state } = event;
  if (type === "route") {
    const label = event.to === "reviewer" ? (event.iteration ? "↺ 第 " + event.iteration + " 次复检" : "→ 审查 ∥ 测试")
      : event.to === "fixer" ? "→ " + event.pending + " 项问题，进入修复"
      : event.pending ? "→ 达到上限，待复核" : "→ 通过";
    row(at("route"), "span", label);
  }
  if (type === "node:done") {
    if (node === "coder" || node === "fixer") {
      active.versions.push({ code: state.code });
      at("testResults").replaceChildren();
    }
    if (node === "tester") {
      const report = state.reviewReport;
      active.versions.at(-1).report = report;
      const box = row(at("testResults"), "details", "");
      const tests = report.tests;
      row(box, "summary", "回归测试 · " + tests.filter(t => t.passed).length + "/" + tests.length + " 通过　查看断言");
      checks(box, report);
      box.open = tests.some(t => !t.passed);
    }
  }
}

export function archive(status) {
  if (!active) return;
  const record = active;
  active = null;
  if (!record.versions.length) return;
  record.status = status;
  records.unshift(record);
  records = records.slice(0, 10);
  try { localStorage.setItem(key, JSON.stringify(records)); }
  catch { at("storageNote").textContent = "浏览器存储空间不足或不可用，本次记录仅在此页可见。"; }
  refresh();
}

function refresh() {
  at("records").hidden = !records.length;
  at("noRuns").hidden = !!records.length;
  at("clearHistory").disabled = !records.length;
  select.replaceChildren();
  records.forEach((r, i) => select.add(new Option(
    new Date(r.started).toLocaleString("zh-CN") + " · " + r.status + " · " + r.requirement.slice(0, 38), i)));
  if (records.length) choose();
}
function choose() {
  const r = records[select.value];
  at("pastRequirement").textContent = r.requirement;
  for (const input of [before, after]) {
    input.replaceChildren();
    r.versions.forEach((_, i) => input.add(new Option(i ? "修复 " + i : "初版", i)));
  }
  after.selectedIndex = r.versions.length - 1;
  compare();
}
function compare() {
  const versions = records[select.value].versions;
  const a = versions[before.value], b = versions[after.value];
  const target = at("changes"), info = at("pastChecks");
  target.replaceChildren();
  info.replaceChildren();
  const report = b.report;
  at("pastSummary").textContent = report ? "本版 " + report.issues.length + " 项问题 · " + report.summary : "该版本未完成检查";
  for (const item of report?.issues ?? []) row(info, "div", item.location + " · " + item.description + " " + item.suggestion, "checkRow");
  checks(info, report);
  at("pastDetails").hidden = !info.childElementCount;
  const diff = window.Diff?.diffLines(a.code, b.code, {timeout: 150, maxEditLength: 2000});
  let added = 0, removed = 0;
  for (const part of diff ?? [{ value: b.code }]) {
    const sign = part.added ? "+ " : part.removed ? "− " : "  ";
    if (part.added) added += part.count;
    if (part.removed) removed += part.count;
    row(target, "span", part.value.replace(/\n$/, "").split("\n").map(line => sign + line).join("\n"),
      part.added ? "added" : part.removed ? "removed" : "");
  }
  at("stats").textContent = !diff ? "仅显示目标版本" : before.value === after.value ? "版本源码" :
    added || removed ? "新增 " + added + " 行 · 删除 " + removed + " 行" : "代码相同";
}
select.onchange = choose;
before.onchange = after.onchange = compare;
at("clearHistory").onclick = () => {
  if (!confirm("清除此浏览器保存的所有运行历史？")) return;
  try { localStorage.removeItem(key); } catch { return; }
  records = [];
  refresh();
};
refresh();
