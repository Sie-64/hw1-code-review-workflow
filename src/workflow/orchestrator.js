/**
 * @file orchestrator.js
 * @description 【Workflow 层】编排器：按 flows.js 的声明调度 Agent，并负责日志与错误兜底。
 *              编排器不认识任何具体 Agent，只认识「节点」这个抽象，因此加节点/改流程不必改它。
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** 各节点执行前必须存在的关键字段，缺失时记录 warning（对应规格书边界情况 #5）。 */
const REQUIRED_FIELDS = {
  coder: ["requirement"],
  reviewer: ["code"],
  tester: ["code"],
  fixer: ["code"],
};

/**
 * Workflow 执行日志器：内存留痕 + JSONL 文件持久化。
 *
 * 文件写入失败时自动降级为「仅控制台输出」，不影响主流程。
 */
export class WorkflowLogger {
  /**
   * @param {object} [options] - 构造参数。
   * @param {string} [options.dir="logs"] - 日志目录。
   * @param {boolean} [options.verbose=false] - 是否输出 debug 级日志。
   * @param {boolean} [options.echo=true] - 是否把日志回显到控制台。
   */
  constructor({ dir = "logs", verbose = false, echo = true } = {}) {
    this.dir = dir;
    this.verbose = verbose;
    this.echo = echo;
    /** @type {Array<Record<string, any>>} 内存中的日志条目。 */
    this.entries = [];
    /** @type {string|null} 日志文件路径。 */
    this.filePath = null;
    /** @type {boolean} 日志文件当前是否可写。 */
    this.fileWritable = false;

    this._initFile();
  }

  /**
   * 初始化日志文件；失败则降级为仅控制台输出。
   *
   * @private
   * @returns {void}
   */
  _initFile() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      // ISO 时间里的冒号在 Windows 上是非法文件名，这里统一替换
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      this.filePath = path.join(this.dir, `workflow-${stamp}-${randomUUID()}.jsonl`);
      fs.appendFileSync(this.filePath, "", "utf-8");
      this.fileWritable = true;
    } catch (err) {
      this.fileWritable = false;
      this.filePath = null;
      console.error(`[logger] 日志文件初始化失败，降级为仅控制台输出：${err.message}`);
    }
  }

  /**
   * 追加一条日志。
   *
   * @param {string} message - 日志正文。
   * @param {Record<string, any>} [extra={}] - 附加结构化字段。
   * @returns {Record<string, any>} 写入的日志条目。
   */
  log(message, extra = {}) {
    const entry = { timestamp: new Date().toISOString(), message, ...extra };
    this.entries.push(entry);
    this._persist(entry);
    if (this.echo) process.stdout.write(`${message}\n`);
    return entry;
  }

  /**
   * 调试级日志：始终写入文件，但只有 verbose 模式才回显到控制台。
   *
   * @param {string} message - 日志正文。
   * @param {Record<string, any>} [extra={}] - 附加结构化字段。
   * @returns {void}
   */
  debug(message, extra = {}) {
    const entry = { timestamp: new Date().toISOString(), level: "debug", message, ...extra };
    this.entries.push(entry);
    this._persist(entry);
    if (this.echo && this.verbose) process.stdout.write(`${message}\n`);
  }

  /**
   * 把条日志写入 JSONL 文件；写入失败则永久降级。
   *
   * @private
   * @param {Record<string, any>} entry - 日志条目。
   * @returns {void}
   */
  _persist(entry) {
    if (!this.fileWritable || !this.filePath) return;
    try {
      fs.appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, "utf-8");
    } catch (err) {
      this.fileWritable = false;
      console.error(`[logger] 日志写入失败，降级为仅控制台输出：${err.message}`);
    }
  }

  /**
   * @returns {string|null} 日志文件路径；不可写时返回 null。
   */
  getFilePath() {
    return this.filePath;
  }

  /**
   * @returns {Array<Record<string, any>>} 内存日志条目的浅拷贝。
   */
  getEntries() {
    return this.entries.slice();
  }
}

/**
 * 编排器：按流程定义驱动节点执行。
 */
export class Orchestrator {
  /**
   * @param {object} options - 构造参数。
   * @param {Record<string, {agent: object, inputMapper: Function, outputMapper: Function}>} options.nodes - 节点注册表。
   * @param {ReturnType<import("./flows.js").createFlow>} options.flow - 流程定义。
   * @param {import("./state.js").WorkflowState} options.state - 共享状态。
   * @param {import("./messageBus.js").MessageBus} options.messageBus - 消息总线。
   * @param {WorkflowLogger} options.logger - 日志器。
   * @param {number} [options.maxSteps=20] - 执行步数安全上限，防止死循环。
   * @param {((event: Record<string, any>) => void)|null} [options.onEvent=null] - 可选的进度事件回调，供 Web 端流式展示。
   */
  constructor({ nodes, flow, state, messageBus, logger, maxSteps = flow.maxSteps ?? 20, onEvent = null }) {
    this.nodes = nodes;
    this.flow = flow;
    this.state = state;
    this.messageBus = messageBus;
    this.logger = logger;
    this.maxSteps = maxSteps;
    this.onEvent = typeof onEvent === "function" ? onEvent : null;
  }

  /**
   * 安全地发送结构化进度事件。接收方断开时不能影响 Workflow 主流程。
   *
   * @private
   * @param {Record<string, any>} event - 进度事件。
   * @returns {void}
   */
  _emitEvent(event) {
    if (!this.onEvent) return;
    try {
      this.onEvent({ ...event, timestamp: Date.now() });
    } catch (err) {
      this.logger.debug(`[orchestrator] 进度事件发送失败：${err.message}`);
    }
  }

  /**
   * 按流程顺序取下一个节点。
   *
   * @param {string} current - 当前节点名。
   * @throws {Error} 当前节点不在流程定义中时抛出。
   * @returns {string} 下一个节点名；已是最后一个则返回 "END"。
   */
  nextNodeInFlow(current) {
    const index = this.flow.nodes.indexOf(current);
    if (index === -1) {
      throw new Error(`节点 ${current} 不在流程定义 nodes 中，请检查 flows.js。`);
    }
    return index === this.flow.nodes.length - 1 ? "END" : this.flow.nodes[index + 1];
  }

  /**
   * 执行整个流程。
   *
   * 终止条件：流转到 "END"、节点重试后仍失败（status=failed）、或超过步数安全上限（抛错）。
   *
   * @returns {Promise<import("./state.js").WorkflowState>} 执行结束后的共享状态。
   */
  async run() {
    const { flow, nodes, state, messageBus, logger } = this;

    state.set("status", "running");
    this._emitEvent({ type: "workflow:start", flow: flow.name });
    let current = flow.entry;
    let steps = 0;

    while (current && current !== "END") {
      steps += 1;
      if (steps > this.maxSteps) {
        state.set("status", "failed");
        throw new Error(
          `Workflow 执行步数超过安全上限 ${this.maxSteps}，流程可能存在死循环（请检查 flows.js 的 condition）。`,
        );
      }

      const group = flow.parallel?.[current] ?? [current];
      // Start all independent branches before waiting. Only commit after all succeed.
      const results = await Promise.allSettled(group.map(async name => {
        const node = nodes[name];
        if (!node) throw new Error("未知节点 " + name);
        const started = Date.now();
        logger.log(`▶ 执行节点：${name}`, { step: steps, branch: name });
        this._emitEvent({ type: "node:start", node: name, step: steps });
        for (const key of REQUIRED_FIELDS[name] ?? []) {
          if (!state.get(key)) logger.log(`节点 ${name} 缺少 ${key}`);
        }
        const input = node.inputMapper(state);
        let result;
        try {
          result = await node.agent.run(input, state);
        } catch (err) {
          logger.log(`节点 ${name} 失败，重试一次：${err.message}`);
          this._emitEvent({ type: "node:retry", node: name, message: err.message });
          result = await node.agent.run(input, state);
        }
        const durationMs = Date.now() - started;
        this._emitEvent({ type: "branch:ready", node: name, durationMs, tests: result.tests });
        return { result, durationMs };
      }));
      if (results.some(r => r.status === "rejected")) {
        const errors = [];
        results.forEach((r, i) => {
          if (r.status !== "rejected") return;
          const message = String(r.reason?.message ?? r.reason);
          errors.push(group[i] + "：" + message);
          this._emitEvent({ type: "node:error", node: group[i], message });
        });
        state.set("status", "failed");
        state.set("error", errors.join(" / "));
        logger.log(state.get("error"));
        this._emitEvent({ type: "workflow:end", status: "failed" });
        return state;
      }
      // Deterministic commit order: reviewer first, then merge test failures.
      group.forEach((name, i) => nodes[name].outputMapper(results[i].value.result, state));
      group.forEach((name, i) => {
        const { result, durationMs } = results[i].value;
        messageBus.publish("node:done", { node: name, result }, "orchestrator");
        logger.log(`✔ 节点完成：${name}`, {
          node: name, step: steps, durationMs, iteration: state.get("iteration"),
          syntax: result.report?.syntax, issueCount: result.issues?.length, tests: result.tests?.length,
        });
        this._emitEvent({
          type: "node:done", node: name, durationMs, count: result.issues?.length,
          state: {
            code: state.get("code"), reviewReport: state.get("reviewReport"),
            issues: state.get("issues") ?? [], iteration: state.get("iteration") ?? 0,
          },
        });
      });

      const next = flow.condition(current, state);
      current = next === "NEXT" ? this.nextNodeInFlow(current) : next;

      this._emitEvent({ type: "route", from: group, to: current,
        iteration: state.get("iteration"), pending: state.get("issues")?.length ?? 0 });
      if (current === "END") {
        const pending = state.get("issues")?.length ?? 0;
        const outcome = pending ? "needs_review" : "passed";
        state.set("outcome", outcome);
        logger.log(pending ? `达到修复上限，仍有 ${pending} 项问题` : "审查通过", { outcome, pending });
      } else {
        logger.log(`↳ 流转到下一个节点：${current}`);
      }
    }

    state.set("status", "done");
    this._emitEvent({ type: "workflow:end", status: "done" });
    return state;
  }
}
