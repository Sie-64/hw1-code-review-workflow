import { execFile } from "node:child_process";

// 只解析标准输入，不加载依赖，也不执行生成的代码。
export function checkSyntax(code) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ["--input-type=module", "--check"],
      { timeout: 5000, maxBuffer: 1024 * 1024 }, (error, _, stderr) => {
        if (!error) return resolve(null);
        const diagnostic = stderr.match(/^SyntaxError: (.+)$/m);
        if (!diagnostic || error.killed) return reject(new Error("Node 语法检查未能完成"));
        resolve({
          severity: "high",
          location: "第 " + (stderr.match(/\[stdin\]:(\d+)/)?.[1] ?? "?") + " 行",
          description: diagnostic[0],
          suggestion: "修正 JavaScript 模块语法后重新检查。",
        });
      });
    child.stdin.on("error", reject);
    child.stdin.end(code);
  });
}
