#!/usr/bin/env node

import "dotenv/config";
import { InferenceClient } from "@huggingface/inference";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { createPatch } from "diff";
import chalk from "chalk";
import ora from "ora";
import gradient from "gradient-string";
import figlet from "figlet";

const HF_TOKEN = process.env.HF_TOKEN;
const EXECUTOR_MODEL_CANDIDATES = [
  process.env.HF_MODEL,
  "Qwen/Qwen2.5-Coder-32B-Instruct",
  "Qwen/Qwen2.5-Coder-7B-Instruct"
].filter(Boolean);
const PLANNER_MODEL_CANDIDATES = [
  process.env.HF_PLANNER_MODEL,
  "deepseek-ai/DeepSeek-V3",
  "Qwen/Qwen2.5-Coder-32B-Instruct"
].filter(Boolean);

if (!HF_TOKEN) {
  console.error(chalk.red("Missing HF_TOKEN"));
  process.exit(1);
}

const hf = new InferenceClient(HF_TOKEN);
const MAX_CONTEXT_FILES = 24;
const MAX_FILE_BYTES = 8_000;
const MAX_CONTEXT_CHARS = 60_000;

let repoRoot = process.cwd();
let repoFiles = [];
let pendingChanges = new Map();
const AUTO_APPLY = (process.env.NONBAS_AUTO_APPLY ?? "true").toLowerCase() !== "false";

function sanitizePathInput(p) {
  return p.trim().replace(/^"|"$/g, "").replace(/^'|'$/g, "");
}

function abs(p) {
  return path.resolve(sanitizePathInput(p));
}

function rel(p) {
  return path.relative(repoRoot, p).replaceAll("\\", "/");
}

function safeInRepo(targetAbs) {
  const root = path.resolve(repoRoot) + path.sep;
  const resolved = path.resolve(targetAbs);
  return resolved === path.resolve(repoRoot) || resolved.startsWith(root);
}

async function exists(p) {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function read(p) {
  return fs.readFile(p, "utf8");
}

async function write(p, c) {
  await ensureParentDirectory(path.dirname(p));
  await fs.writeFile(p, c, "utf8");
}

async function ensureParentDirectory(dirPath) {
  const resolved = path.resolve(dirPath);
  const parsed = path.parse(resolved);
  const segments = resolved.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;

  for (const seg of segments) {
    current = path.join(current, seg);
    const st = await fs.stat(current).catch(() => null);
    if (!st) {
      await fs.mkdir(current);
      continue;
    }
    if (!st.isDirectory()) {
      const err = new Error(`Path conflict: '${current}' exists as a file, not a directory.`);
      err.code = "PATH_CONFLICT";
      throw err;
    }
  }
}

async function walk(dir) {
  const out = [];
  const stack = [dir];

  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch (err) {
      if (err && (err.code === "EPERM" || err.code === "EACCES")) continue;
      throw err;
    }

    for (const e of entries) {
      if (["node_modules", ".git", "dist", "build", ".next"].includes(e.name)) continue;
      const full = path.join(current, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) stack.push(full);
      else out.push(full);
    }
  }

  return out;
}

async function scan() {
  repoFiles = await walk(repoRoot);
  console.log(chalk.green(`Scanned ${repoFiles.length} files in ${repoRoot}`));
}

function extractJson(text) {
  const cleaned = text.replace(/```json|```/gi, "").trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  if (first === -1 || last === -1 || last <= first) {
    throw new Error("Model did not return JSON object");
  }
  return JSON.parse(cleaned.slice(first, last + 1));
}

async function buildContext(files) {
  const selected = files.slice(0, MAX_CONTEXT_FILES);
  const chunks = [];
  let totalChars = 0;

  for (const f of selected) {
    try {
      const st = await fs.stat(f);
      if (st.size > MAX_FILE_BYTES) continue;
      const content = await read(f);
      const chunk = `FILE:${rel(f)}\n${content}`;
      if (totalChars + chunk.length > MAX_CONTEXT_CHARS) break;
      chunks.push(chunk);
      totalChars += chunk.length;
    } catch {
      // Skip unreadable files.
    }
  }

  return chunks.join("\n\n");
}

function parseWorkspaceFromPrompt(text) {
  const m = text.trim().match(/^([A-Za-z]:\\[^\r\n]+?)\s+(.+)$/);
  if (!m) return { workspace: null, instruction: text.trim() };
  return { workspace: m[1].trim(), instruction: m[2].trim() };
}

function parseFilesFlag(instruction) {
  const m = instruction.match(/\s--files\s+(.+)$/);
  if (!m) return { pureInstruction: instruction.trim(), selected: [] };
  const raw = m[1];
  const pureInstruction = instruction.slice(0, m.index).trim();
  const selected = raw
    .split(",")
    .map((x) => sanitizePathInput(x))
    .filter(Boolean)
    .map((x) => path.isAbsolute(x) ? x : path.join(repoRoot, x));
  return { pureInstruction, selected };
}

async function callModelWithFallback(messages, modelCandidates) {
  let lastErr;
  for (const model of modelCandidates) {
    try {
      const res = await hf.chatCompletion({
        model,
        messages,
        max_tokens: 6000,
        temperature: 0.2
      });
      return res;
    } catch (err) {
      lastErr = err;
      continue;
    }
  }
  throw lastErr;
}

function normalizePlan(parsed, fallbackFiles) {
  const affected = Array.isArray(parsed?.affected_files)
    ? parsed.affected_files.filter((x) => typeof x === "string")
    : [];
  return {
    thought_process: typeof parsed?.thought_process === "string" ? parsed.thought_process : "",
    affected_files: affected.length ? affected : fallbackFiles.map((f) => rel(f)),
    commands_to_run: Array.isArray(parsed?.commands_to_run)
      ? parsed.commands_to_run.filter((x) => typeof x === "string")
      : [],
    summary: typeof parsed?.summary === "string" ? parsed.summary : "No summary"
  };
}

async function autoAgent(rawInstruction) {
  const { workspace, instruction: maybeInstruction } = parseWorkspaceFromPrompt(rawInstruction);
  if (workspace) {
    const nextRoot = abs(workspace);
    const st = await fs.stat(nextRoot).catch(() => null);
    if (!st?.isDirectory()) throw new Error(`Workspace not found: ${workspace}`);
    repoRoot = nextRoot;
    await scan();
  }

  if (!repoFiles.length) {
    await scan();
  }

  const { pureInstruction, selected } = parseFilesFlag(maybeInstruction);
  const candidateFiles = selected.length ? selected : repoFiles;
  const safeFiles = candidateFiles.filter((f) => safeInRepo(abs(f)));

  if (!safeFiles.length) {
    throw new Error("No files available for context. Use 'open <folder>' first.");
  }

  const spinner = ora("AI Thinking: Planner...").start();
  let parsed;

  try {
    const plannerContext = safeFiles.slice(0, MAX_CONTEXT_FILES).map((f) => rel(f));
    const plannerRes = await callModelWithFallback([
      {
        role: "system",
        content:
          "You are Architect Neural Engine. Return ONLY JSON: {\"thought_process\":\"...\",\"affected_files\":[\"path\"],\"commands_to_run\":[\"cmd\"],\"summary\":\"...\"}. No markdown."
      },
      {
        role: "user",
        content: `Repo root: ${repoRoot}\nInstruction: ${pureInstruction}\nAvailable files:\n${JSON.stringify(plannerContext, null, 2)}`
      }
    ], PLANNER_MODEL_CANDIDATES);

    const plannerContent = plannerRes.choices?.[0]?.message?.content || "";
    const plannerJson = extractJson(plannerContent);
    const plan = normalizePlan(plannerJson, safeFiles);
    spinner.text = "AI Thinking: Executor...";

    const planPathsAbs = [...new Set(plan.affected_files.map((p) => abs(path.join(repoRoot, p))))].filter((p) =>
      safeInRepo(p)
    );
    const executorFiles = planPathsAbs.length ? planPathsAbs : safeFiles;
    const context = await buildContext(executorFiles);

    const res = await callModelWithFallback([
      {
        role: "system",
        content:
          "You are Qwen-Code-Pro. Return ONLY JSON: {\"files\":[{\"path\":\"relative/path\",\"content\":\"full file content\"}],\"summary\":\"text\"}. No markdown."
      },
      {
        role: "user",
        content:
          `Repo root: ${repoRoot}\nInstruction: ${pureInstruction}\n` +
          `Plan:\n${JSON.stringify(plan, null, 2)}\nOnly edit within repo root.\n\nContext:\n${context}`
      }
    ], EXECUTOR_MODEL_CANDIDATES);

    const content = res.choices?.[0]?.message?.content || "";
    parsed = extractJson(content);
    console.log(chalk.cyan(`Plan: ${plan.summary}`));
    if (plan.affected_files.length) {
      console.log(chalk.cyan(`Plan files: ${plan.affected_files.join(", ")}`));
    }
  } finally {
    spinner.stop();
  }

  if (!Array.isArray(parsed.files)) {
    throw new Error("Invalid JSON: files must be an array");
  }

  pendingChanges.clear();

  for (const f of parsed.files) {
    if (!f?.path || typeof f.content !== "string") continue;
    const full = abs(path.join(repoRoot, f.path));
    if (!safeInRepo(full)) {
      console.log(chalk.yellow(`Skip unsafe path: ${f.path}`));
      continue;
    }
    pendingChanges.set(full, f.content);
  }

  if (!pendingChanges.size) {
    console.log(chalk.yellow("No valid file changes returned."));
    return;
  }

  for (const [file, content] of pendingChanges) {
    let before = "";
    if (await exists(file)) before = await read(file);
    const patch = createPatch(rel(file), before, content);
    console.log(patch);
  }

  console.log(chalk.cyan(parsed.summary ? `Summary: ${parsed.summary}` : ""));
  if (AUTO_APPLY) {
    await apply();
  } else {
    console.log(chalk.yellow("type apply to write changes"));
  }
}

async function apply() {
  if (!pendingChanges.size) {
    console.log(chalk.yellow("No pending changes."));
    return;
  }

  const failed = [];
  for (const [f, c] of pendingChanges) {
    try {
      await write(f, c);
      console.log(chalk.green("Saved"), rel(f));
    } catch (err) {
      failed.push({ file: f, message: err.message });
      console.log(chalk.red("Failed"), rel(f), "-", err.message);
    }
  }
  pendingChanges.clear();

  if (failed.length) {
    console.log(chalk.yellow(`Apply completed with ${failed.length} failed file(s).`));
  }
}

function printHelp() {
  console.log(chalk.cyan("Commands:"));
  console.log("  open <folder>");
  console.log("  files                # list scanned files count");
  console.log(`  apply                # manual mode only (AUTO=${AUTO_APPLY ? "on" : "off"})`);
  console.log("  exit");
  console.log("  <instruction>");
  console.log("  <abs-folder> <instruction>");
  console.log("  <instruction> --files src/a.js,src/b.ts");
}

async function main() {
  console.log(gradient.pastel(figlet.textSync("NONBAS AI")));
  printHelp();

  const rl = readline.createInterface({ input, output });

  try {
    while (true) {
      const cmdRaw = await rl.question("> ");
      const cmd = cmdRaw.trim();

      if (!cmd) continue;
      if (cmd === "exit") break;

      try {
        if (cmd.startsWith("open ")) {
          repoRoot = abs(cmd.slice(5));
          const st = await fs.stat(repoRoot).catch(() => null);
          if (!st?.isDirectory()) throw new Error(`Folder not found: ${repoRoot}`);
          console.log(chalk.green("Opened"), repoRoot);
          await scan();
          continue;
        }

        if (cmd === "files") {
          console.log(chalk.green(`Repo: ${repoRoot}`));
          console.log(chalk.green(`Files: ${repoFiles.length}`));
          continue;
        }

        if (cmd === "apply") {
          await apply();
          continue;
        }

        await autoAgent(cmd);
      } catch (err) {
        console.error(chalk.red("Error:"), err.message);
      }
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error(chalk.red("Fatal:"), err.message);
  process.exitCode = 1;
});
