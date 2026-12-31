# Code Review Workflow（多 Agent 协作工作流）

> 四个 Agent 协作的代码审查 Workflow：**编码 →（审查 ∥ 测试）→ 按需修复与复检**，审查有问题就自动进入修复、修完再审查，直到问题清零或达到最大轮次。

## 快速验收

在项目目录使用 Node.js 18 或更高版本运行以下命令。初次安装依赖需要联网，后两步无需联网或配置密钥。

```bash
npm ci
npm run demo:offline
npm test
```

离线演示使用固定的模型回复。初版 `add` 误用了减法，审查指出错误，修复改成加法，复检通过。可以在日志中查看六次节点执行的顺序、耗时、语法检查结果和问题数。真实模型运行方式见下文。

Reviewer 核对需求和语法，Tester 同步在 QuickJS 中运行断言。审查通过只表示当前检查未发现问题，仍应进行功能测试。

| CLI 退出码 | 含义 |
|---|---|
| 0 | 审查通过 |
| 1 | 配置、输入或运行失败 |
| 2 | 已到修复上限，仍有问题，输出需人工复核 |

## 1. 项目简介

本项目是 **Simple Workflow MVP（2 Weeks）** 作业的实现，方向为 **代码审查流程**。

它由 4 个职责单一的 Agent 组成，通过**共享 State + 消息总线**协作：

| Agent | 职责 | 读 | 写 |
|---|---|---|---|
| `CoderAgent` | 根据需求生成初版代码 | `requirement` | `code` |
| `ReviewerAgent` | 审查代码，输出**结构化问题清单** | `requirement`、`code` | `reviewReport`、`issues` |
| `TesterAgent` | 生成并执行用例，复检沿用初版断言 | `requirement`、`code`、`cases` | `cases`、`reviewReport.tests`、`issues` |
| `FixerAgent` | 按问题清单修复代码 | `requirement`、`code`、`issues` | `code`、`iteration` |

核心特性：

- 🔁 **条件分支 + 循环**：`issues` 为空则审查后直接结束；不为空则进修复，修完回到审查复检（受 `WORKFLOW_MAX_ITERATIONS` 限制）
- 🧩 **声明式流程**：流程写在 `flows.js` 的 `condition` 里，编排器不含任何硬编码流程
- 📡 **Agent 间通信**：Agent 不互相调用，全部通过 `WorkflowState` 读写 + `MessageBus` 广播
- 🗂️ **状态可追溯**：每次 `state.set()` 自动打深拷贝快照，可回放「哪个节点改了什么」
- 📝 **执行日志**：`logs/workflow-<时间戳>.jsonl` 记录每一步
- 🛡️ **错误处理**：LLM 指数退避重试；节点失败重试 1 次；JSON 解析失败自动纠正重试；死循环安全上限

## 2. 技术栈

| 组件 | 选型 |
|---|---|
| 运行时 | Node.js ≥ 18（ESM 模块） |
| LLM | DeepSeek（`deepseek-chat`，OpenAI 兼容协议，可一键切换 OpenAI / 通义千问 / Kimi） |
| 编排 | 自研声明式 Workflow（不引入 LangChain 等重框架） |
| CLI | `commander` 参数解析 + `chalk` 彩色输出 |
| Web UI | 原生 HTML / CSS / ES Modules + Node 内置 `http`，通过 NDJSON 流式展示节点进度 |
| 代码执行沙箱 | QuickJS WebAssembly，单例运行限时 250 ms、堆内存上限 16 MiB |
| 依赖 | `openai` / `dotenv` / `commander` / `chalk` |

## 3. 环境安装

要求 **Node.js >= 18**。

```bash
# 先进入仓库根目录（即包含 package.json 的目录）
node --version   # 需 >= 18
npm install
cp .env.example .env
```

> Windows（PowerShell）下复制命令为：`copy .env.example .env`

> ⚠️ **`cp .env.example .env` 只做一次。** 如果 `.env` 已经配置好，再执行这条命令会把你的 Key 覆盖回模板占位符
> `your_api_key_here`，之后运行会收到 401（报错长这样：`401 Authentication Fails, Your api key: ****here is invalid`）。
> 遇到这个报错先打开 `.env` 确认 Key 是不是被覆盖了。

## 4. 配置 API Key

编辑仓库根目录下的 `.env`（本项目当前默认接入 **DeepSeek**）：

```dotenv
OPENAI_API_KEY=sk-你的密钥
OPENAI_BASE_URL=https://api.deepseek.com/v1
OPENAI_MODEL=deepseek-chat
```

### 切换模型

只需改 `OPENAI_BASE_URL` 与 `OPENAI_MODEL` 两项，代码无需任何改动：

| 服务 | OPENAI_BASE_URL | OPENAI_MODEL 示例 |
|---|---|---|
| **DeepSeek（当前默认）** | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| 通义千问（DashScope 兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| Kimi（Moonshot） | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` |

其余可调参数：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LLM_TIMEOUT` | `60000` | 单次 LLM 请求超时（毫秒） |
| `LLM_MAX_RETRIES` | `3` | 单次请求最大重试次数（指数退避） |
| `AGENT_MAX_MEMORY_TURNS` | `10` | 单 Agent 记忆保留的最大对话轮数 |
| `WORKFLOW_MAX_ITERATIONS` | `3` | 「修复 → 再审查」的最大迭代轮次 |

## 5. 如何运行

先进入仓库根目录（即包含 `package.json` 的目录）。

### 5.1 浏览器界面（推荐）

```bash
npm run web
```

看到 `Code Review Studio 已启动` 后，浏览器打开：

```text
http://127.0.0.1:3000
```

Web 界面支持：

- 示例需求一键填入、字符数与边界提示；
- 四个 Agent 的实时状态、分支和回流路径
- 在“运行历史”中选择两版代码，查看增删行、各版问题及测试断言。当前浏览器最多保留 10 条有代码的记录，可清空。
- 审查问题按 `high / medium / low` 分级展示；
- 最终代码实时预览、复制与下载；
- API Key 仅由 Node 服务端从 `.env` 读取，不会发送到浏览器。

如端口被占用，可临时指定其他端口：

```bash
WEB_PORT=3001 npm run web
```

### 5.2 命令行界面

```bash
# 1) 用需求文件跑完整流程（推荐先跑这个）
npm run demo
# 等价于
npm start -- --requirement examples/requirements.md

# 2) 直接传需求文本
npm start -- --requirement-text "实现一个加法函数 add(a, b)，非法参数要抛错"

# 3) 把最终代码落盘
npm start -- --requirement examples/requirements.md --out output/todolist.js

# 4) 看更细的调试日志（节点输入等）
npm start -- --requirement examples/requirements.md --verbose
```

## 6. 流程图

```mermaid
flowchart TD
  C[Coder 生成代码] --> R[Reviewer 需求与语法检查]
  C --> T[Tester 执行断言]
  R --> J{合并问题}
  T --> J
  J -->|无问题| P[通过]
  J -->|仍有问题且已达上限| M[人工复核]
  J -->|仍可修复| F[Fixer 更新代码]
  F --> R
  F --> T
```

任何分支在重试耗尽后失败，流程都会停止。完整运行时不会将另一分支的结果单独判定为通过。

## 7. 项目结构

```
code-review-workflow/                  # Git 仓库与提交包根目录
│
├── README.md                          # 项目说明（本文件）
├── Design.md                          # 设计文档
├── package.json                       # 项目清单
├── .env.example                       # 环境变量模板
├── .gitignore
├── web/                               # 浏览器界面（HTML / CSS / 原生 JS）
│   ├── index.html
│   ├── styles.css
│   └── app.js
│
├── src/
│   ├── index.js                       # 【入口层】CLI 入口
│   │
│   ├── config.js                      # 【配置层】环境变量
│   ├── web/
│   │   └── server.js                  # Web 静态服务 + 流式 Workflow API
│   │
│   ├── core/                          # 【核心层】与项目1类似
│   │   ├── llmClient.js               # LLM 调用封装（复用项目1）
│   │   ├── memory.js                  # 单 Agent 记忆（复用项目1）
│   │   └── prompts.js                 # 通用 Prompt 片段
│   │
│   ├── agents/                        # 【Agent 层】每个 Agent 一个文件
│   │   ├── testerAgent.js             # 用例生成和回归测试
│   │   ├── baseAgent.js               # Agent 基类：统一 LLM 调用 + 工具 + 消息收发
│   │   ├── coderAgent.js              # 编码 Agent
│   │   ├── reviewerAgent.js           # 审查 Agent（复用项目1的审查能力）
│   │   └── fixerAgent.js              # 修复 Agent
│   │
│   ├── workflow/                      # 【Workflow 层】编排核心
│   │   ├── state.js                   # 共享状态 State（读写 + 快照）
│   │   ├── messageBus.js              # 消息总线（Agent 间通信）
│   │   ├── orchestrator.js            # 编排器：按流程调度 Agent
│   │   ├── nodes.js                   # 节点定义：每个节点 = 一个 Agent + 输入输出映射
│   │   └── flows.js                   # 流程定义：声明式描述流程（顺序 + 条件 + 循环）
│   │
│   └── tools/                         # 【工具层】复用项目1
│       ├── registry.js                # 工具注册表
│       ├── fileTool.js                # read_file
│       └── codeTool.js                # execute_code
│
├── examples/
│   ├── offline.js                     # 固定回复演示
│   └── requirements.md                # 示例需求文档（编码 Agent 的输入）
│
└── logs/                              # 运行日志输出目录（不进仓库）
```

> `node_modules/`、`.env`、`logs/` 都不进仓库，见 `.gitignore`。

## 8. 验收与限制

运行 `npm run demo:offline` 可复现初版减法错误。首轮有一项断言失败，修复后两项均通过。运行 `npm test` 检查并行调度、报告校验、异常重试、沙箱超时和停止条件。

在网页中点击“分页工具”并提交。打开“查看断言”核对测试内容。若产生修复版本，可在“运行历史与版本对比”中选择初版和修复版。若初版直接通过，页面只展示一份源码。

Tester 仅支持自包含的同步 JavaScript ES 模块。网络、文件、Node 内置模块和外部包不可用。用例由模型生成，可能遗漏边界或错误理解需求。遇到异常请同时检查断言和源代码。请勿将含有真实密钥的 .env、日志或本地运行记录打包提交。
