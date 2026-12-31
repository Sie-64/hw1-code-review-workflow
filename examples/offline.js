import { simulate } from "./simulation.js";
console.log("离线演示 | 使用预设模型回复，不访问网络。任务是实现两数相加。");
const { state, events, logger } = await simulate({ echo: true });
for (const event of events.filter(e => e.type === "node:done")) {
  const { code, reviewReport } = event.state;
  if (event.node === "tester") {
    console.log("tester", reviewReport.tests.map(t => t.name + (t.passed ? " ✓" : " ×")).join(" / "));
  } else console.log(event.node, reviewReport?.summary ?? code);
}
console.log("结果", state.outcome, "修复轮次", state.iteration, "日志", logger.getFilePath());
if (state.outcome !== "passed" || state.iteration !== 1) process.exitCode = 1;
