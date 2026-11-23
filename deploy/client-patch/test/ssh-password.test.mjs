import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function hash(password) {
  return execFileSync("openssl", ["passwd", "-1", "-salt", "openxiao", "-stdin"], {
    input: password + "\n", encoding: "utf8",
  }).trim();
}

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "xiaoai-ssh-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["src", "package.json"]) {
    cpSync(new URL("../" + name, import.meta.url), join(dir, name), { recursive: true });
  }
  for (const sub of ["patches", "assets", "temp/test", "temp/squashfs-root/etc", "temp/squashfs-root/dev"]) {
    mkdirSync(join(dir, sub), { recursive: true });
  }
  const shadow = join(dir, "temp/squashfs-root/etc/shadow");
  writeFileSync(shadow, "root:!:0:0:99999:7:::\n");
  writeFileSync(join(dir, "assets/.model"), "OH2P");
  writeFileSync(join(dir, "assets/test.bin"), "");
  writeFileSync(join(dir, "patches/login.patch"),
    "--- a/etc/shadow\n+++ b/etc/shadow\n@@ -1 +1 @@\n-root:!:0:0:99999:7:::\n+root:{SSH_PASSWORD}:0:0:99999:7:::\n");
  function run(stage, password) {
    const env = { ...process.env };
    if (password === undefined) delete env.SSH_PASSWORD;
    else env.SSH_PASSWORD = password;
    const result = spawnSync("npm", ["run", "--silent", stage], { cwd: dir, env, encoding: "utf8" });
    if (result.error) throw result.error;
    return { status: result.status, log: result.stdout + result.stderr };
  }
  return { dir, shadow, run };
}

test("只配置 .env：从最终镜像验证密码，错误的镜像不会发布", t => {
  const { dir, shadow, run } = fixture(t);
  const password = "test # $HOME & |";
  writeFileSync(join(dir, ".env"), '\uFEFFSSH_PASSWORD="' + password + '"\r\n');
  execFileSync("mksquashfs", ["temp/squashfs-root", "temp/test/root.squashfs", "-comp", "xz", "-noappend", "-no-xattrs"], { cwd: dir });
  const image = join(dir, "assets/test/root-patched.squashfs");
  const expected = hash(password);
  for (const stage of ["patch", "squashfs"]) {
    const { status, log } = run(stage);
    assert.ok(!log.includes(password) && !log.includes(expected));
    assert.equal(status, 0, stage + ": " + log);
  }
  const packed = execFileSync("unsquashfs", ["-cat", image, "etc/shadow"], { encoding: "utf8" });
  assert.ok(packed.split(":")[1] === expected);
  rmSync(image);
  writeFileSync(shadow, "root:!:0:0:99999:7:::\n");
  const failed = run("squashfs");
  assert.notEqual(failed.status, 0);
  assert.match(failed.log, /root 密码与 SSH_PASSWORD 配置不一致/);
  assert.ok(!existsSync(image));
});

for (const [name, file, env, expected] of [
  ["环境变量优先", "from-file", "from-env", "from-env"],
  ["容器没有 .env", undefined, "from-env", "from-env"],
  ["未配置时保留默认密码", undefined, undefined, "open-xiaoai"],
  ["显式留空时报错", "", undefined, null],
  ["过长的密码不允许被截断", "a".repeat(257), undefined, null],
]) {
  test(name, t => {
    const { dir, shadow, run } = fixture(t);
    if (file !== undefined) writeFileSync(join(dir, ".env"), "SSH_PASSWORD=" + file + "\n");
    const { status } = run("patch", env);
    if (expected === null) return assert.notEqual(status, 0);
    assert.equal(status, 0);
    assert.ok(readFileSync(shadow, "utf8").split(":")[1] === hash(expected));
  });
}

test("无法解析的文件编码不能回退到默认密码", t => {
  const { dir, run } = fixture(t);
  writeFileSync(join(dir, ".env"), Buffer.from("SSH_PASSWORD=from-file\r\n", "utf16le"));
  const { status, log } = run("patch");
  assert.notEqual(status, 0);
  assert.match(log, /UTF-8/);
});

test("补丁没有写入密码时不能报告成功", t => {
  const { dir, run } = fixture(t);
  rmSync(join(dir, "patches/login.patch"));
  const { status, log } = run("patch", "from-env");
  assert.notEqual(status, 0);
  assert.match(log, /root 密码与 SSH_PASSWORD 配置不一致/);
});
