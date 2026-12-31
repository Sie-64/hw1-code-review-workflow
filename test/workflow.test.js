import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { simulate, clean, problem, fixed } from "../examples/simulation.js";
import { checkSyntax } from "../src/tools/syntaxCheck.js";
const dir = mkdtempSync(join(tmpdir(), "workflow-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const run = options => simulate({ dir, ...options });
test("无问题时跳过修复", async () => {
  const { state, prompts } = await run({ initial: fixed, reviews: [clean] });
  assert.equal(state.outcome, "passed");
  assert.deepEqual(prompts.map(p => p.name), ["coder", "reviewer", "tester"]);
});
test("原始需求贯穿修复和复检，消息与持久日志记录同一顺序", async () => {
  const { state, prompts, messageBus, logger } = await run();
  assert.equal(state.code, fixed);
  assert.equal(state.iteration, 1);
  assert.equal(state.outcome, "passed");
  assert.ok(prompts.every(p => p.text.includes(state.requirement)));
  assert.match(prompts[3].text, /减法不满足/);
  assert.ok(prompts[4].text.includes(fixed));
  const order = ["coder", "reviewer", "tester", "fixer", "reviewer", "tester"];
  assert.deepEqual(messageBus.getHistory().filter(m => m.topic === "node:done").map(m => m.payload.node), order);
  const logs = readFileSync(logger.getFilePath(), "utf8").trim().split("\n").map(JSON.parse);
  assert.deepEqual(logs.filter(l => l.node).map(l => l.node), order);
  assert.equal(logs.at(-1).outcome, "passed");
});
test("模型漏报语法错误时仍触发修复", async () => {
  const { state, prompts } = await run({ initial: "const x = ;", reviews: [clean, clean] });
  assert.match(prompts[3].text, /SyntaxError/);
  assert.equal(state.reviewReport.syntax, "passed");
  assert.equal(state.iteration, 1);
});
test("语法检查不执行代码", async () => {
  assert.equal(await checkSyntax("throw Error('不可执行')"), null);
});
test("报告格式纠正成功后继续", async () => {
  const { state, prompts } = await run({ initial: fixed, reviews: ["{}", clean] });
  assert.equal(prompts.length, 4);
  assert.equal(state.outcome, "passed");
});
test("非法报告不能作为零问题报告", async () => {
  const { state, events } = await run({ reviews: ["bad", '{"summary":"ok"}', '{"summary":"ok","issues":[null]}', "[" + clean + "]"] });
  assert.equal(state.status, "failed");
  assert.match(state.error, /报告格式/);
  assert.equal(events.filter(e => e.type === "node:retry").length, 1);
});
test("节点临时故障后恢复", async () => {
  const { state } = await run({ initial: fixed, reviews: [new Error("暂时不可用"), clean] });
  assert.equal(state.outcome, "passed");
});
test("达到上限时保留未解决问题", async () => {
  const { state } = await run({ maxIterations: 1, reviews: [problem, problem], repair: "export const add = (a,b) => a-b;" });
  assert.equal(state.outcome, "needs_review");
  assert.ok(state.issues.length >= 1);
  assert.equal(state.iteration, 1);
});
test("空代码会停止流程", async () => {
  assert.equal((await run({ initial: "" })).state.status, "failed");
});

test("两路同时启动，等待全部完成后汇合，修复后复用原断言", async () => {
  const { events, state, prompts } = await run({ reviews: [clean, clean] });
  const branch = events.filter(e => ["reviewer", "tester"].includes(e.node));
  assert.deepEqual(branch.slice(0, 2).map(e => e.type), ["node:start", "node:start"]);
  assert.ok(branch.slice(2, 4).every(e => e.type === "branch:ready"));
  assert.equal(prompts.filter(p => p.name === "tester").length, 1);
  const rounds = branch.filter(e => e.type === "node:done" && e.node === "tester");
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].state.reviewReport.tests[0].passed, false);
  assert.deepEqual(rounds.map(e => e.state.reviewReport.tests[0].expression), ["api.add(1,2)===3", "api.add(1,2)===3"]);
  assert.equal(state.outcome, "passed");
  assert.deepEqual(events.filter(e => e.type === "route").map(e => e.to), ["reviewer","fixer","reviewer","END"]);
});
test("Tester 格式异常时不能把单路成功计作通过", async () => {
  const { state, prompts } = await run({ initial: fixed, reviews: [clean], specs: [] });
  assert.equal(state.status, "failed");
  assert.equal(state.reviewReport, undefined);
  assert.equal(prompts.filter(p => p.name === "tester").length, 2);
});
test("沙箱拒绝宿主模块，隔离用例并中断死循环", async () => {
  const { runCase } = await import("../src/agents/testerAgent.js");
  assert.ok(await runCase('import fs from "node:fs";export const a=2', "api.a===2"));
  assert.equal(await runCase("export let a=1", "typeof process==='undefined' && api.a===1"), "");
  assert.ok(await runCase("while(true){}; export let a=1", "api.a===1"));
});
