import { WorkflowState } from "../src/workflow/state.js";
import { MessageBus } from "../src/workflow/messageBus.js";
import { createNodes } from "../src/workflow/nodes.js";
import { createFlow } from "../src/workflow/flows.js";
import { Orchestrator, WorkflowLogger } from "../src/workflow/orchestrator.js";

export const clean = JSON.stringify({ summary: "未发现问题", issues: [] });
export const problem = JSON.stringify({
  summary: "计算符号有误",
  issues: [{ severity: "high", location: "add", description: "减法不满足求和需求", suggestion: "改用加法" }],
});
export const fixed = "export function add(a,b) { return a + b; }";
const fence = code => ["```js", code, "```"].join("\n");

// 只替换模型响应。保留 Agent 记忆、输入映射、语法检查、消息和编排逻辑。
export async function simulate({
  initial = "export function add(a,b) { return a - b; }",
  reviews = [problem, clean], repair = fixed, maxIterations = 3, echo = false,
  dir = "logs",
  specs = [{name:"相加",expression:"api.add(1,2)===3"},{name:"零值",expression:"api.add(0,0)===0"}],
} = {}) {
  const config = { apiKey: "offline", model: "offline", maxIterations, maxMemoryTurns: 10 };
  const state = new WorkflowState({ requirement: "用 add(a,b) 返回两数之和", iteration: 0 });
  const messageBus = new MessageBus();
  const logger = new WorkflowLogger({ dir, echo });
  const nodes = createNodes({ config, messageBus });
  const prompts = [];
  const events = [];
  let i = 0;
  for (const [name, node] of Object.entries(nodes)) {
    node.agent.llm.chat = async messages => {
      prompts.push({ name, text: messages.at(-1).content });
      if (name === "tester") return JSON.stringify(specs);
      if (name === "coder") return fence(initial);
      if (name === "fixer") return fence(repair);
      const answer = reviews[i++];
      if (answer instanceof Error) throw answer;
      if (answer === undefined) throw new Error("模拟回复耗尽");
      return answer;
    };
  }
  const workflow = new Orchestrator({ nodes, flow: createFlow(config), state, messageBus,
    logger, onEvent: event => events.push(event) });
  await workflow.run();
  return { state: state.toJSON(), events, prompts, messageBus, logger };
}
