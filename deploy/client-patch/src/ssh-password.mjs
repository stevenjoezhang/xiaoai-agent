import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

function passwordHash() {
  let password = process.env.SSH_PASSWORD;
  if (password === undefined) {
    try {
      const raw = readFileSync(new URL("../.env", import.meta.url));
      const env = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      if (env.includes("\0")) throw new Error();
      password = parseEnv(env).SSH_PASSWORD;
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error("无法读取 .env，请确认它是 UTF-8 文本文件");
    }
  }
  if (password === undefined) {
    console.error("未设置 SSH_PASSWORD，将使用公开的默认密码。");
    password = "open-xiaoai";
  }
  if (!password || /[\r\n\0]/.test(password)) {
    throw new Error("SSH_PASSWORD 不能为空或包含换行符、NUL");
  }
  // 部分 OpenSSL 版本会静默截断更长的输入。
  if (Buffer.byteLength(password) > 256) throw new Error("SSH_PASSWORD 不能超过 256 字节");
  const hash = execFileSync("openssl", ["passwd", "-1", "-salt", "openxiao", "-stdin"], {
    input: password + "\n", encoding: "utf8", stdio: ["pipe", "pipe", "ignore"],
  }).trim();
  if (!/^\$1\$openxiao\$[./A-Za-z0-9]{22}$/.test(hash)) {
    throw new Error("无法生成 SSH 密码哈希");
  }
  return hash;
}

try {
  const [, , mode, file] = process.argv;
  if (mode === "render") {
    const patch = readFileSync(file, "utf8");
    process.stdout.write(patch.replaceAll("{SSH_PASSWORD}", () => passwordHash()));
  } else if (mode === "verify") {
    const roots = readFileSync(0, "utf8").split("\n").filter(line => line.startsWith("root:"));
    if (roots.length !== 1 || roots[0].split(":")[1] !== passwordHash()) {
      throw new Error("/etc/shadow 中的 root 密码与 SSH_PASSWORD 配置不一致");
    }
  } else {
    throw new Error("未知的 SSH 密码处理方式");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
