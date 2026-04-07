#!/usr/bin/env node

import { Command } from "commander";
import { execSync } from "child_process";
import * as readline from "readline/promises";

// ANSI colors
const c = {
  reset: "\x1b[0m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  dim: "\x1b[2m",
  bold: "\x1b[1m",
};

function run(cmd: string): string {
  try {
    return execSync(cmd, { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
  } catch {
    return "";
  }
}

function detectDefaultBranch(): string {
  // Try refs to figure out the default branch
  const branches = run("git branch --list main master");
  if (branches.includes("main")) return "main";
  if (branches.includes("master")) return "master";
  // Fallback: check origin
  const remoteDefault = run("git symbolic-ref refs/remotes/origin/HEAD 2>/dev/null").replace("refs/remotes/origin/", "");
  if (remoteDefault) return remoteDefault;
  return "main";
}

function getCurrentBranch(): string {
  return run("git rev-parse --abbrev-ref HEAD");
}

function getMergedBranches(defaultBranch: string): string[] {
  const output = run(`git branch --merged ${defaultBranch}`);
  return output
    .split("\n")
    .map((b) => b.replace(/^\*?\s+/, "").trim())
    .filter(Boolean);
}

function getRemoteMergedBranches(defaultBranch: string): string[] {
  const output = run(`git branch -r --merged origin/${defaultBranch}`);
  return output
    .split("\n")
    .map((b) => b.trim().replace(/^origin\//, ""))
    .filter((b) => b && !b.includes("HEAD") && b !== defaultBranch);
}

function deleteLocalBranches(branches: string[]): { deleted: string[]; failed: string[] } {
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const branch of branches) {
    const result = run(`git branch -d ${branch}`);
    if (result) {
      deleted.push(branch);
    } else {
      failed.push(branch);
    }
  }
  return { deleted, failed };
}

function deleteRemoteBranches(branches: string[]): { deleted: string[]; failed: string[] } {
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const branch of branches) {
    const output = run(`git push origin --delete ${branch} 2>&1`);
    if (output.includes("deleted")) {
      deleted.push(branch);
    } else {
      failed.push(branch);
    }
  }
  return { deleted, failed };
}

async function promptSelect(branches: string[]): Promise<string[]> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const selected = new Set(branches);

  // Show all branches as selected by default
  for (const branch of branches) {
    console.log(`  ${c.green}✓${c.reset} ${branch}`);
  }
  console.log(`\n${c.dim}Toggle branches by number (e.g. "1 3"), or press Enter to confirm${c.reset}`);

  const answer = (await rl.question(`${c.bold}Delete these branches? [Y/n/a=all/none]${c.reset} `)).trim().toLowerCase();
  rl.close();

  if (answer === "" || answer === "y" || answer === "yes") return [...selected];
  if (answer === "a" || answer === "all") return [...selected];
  if (answer === "n" || answer === "none") return [];

  // Parse numbers to deselect
  const nums = answer.split(/[\s,]+/).map(Number).filter((n) => n >= 1 && n <= branches.length);
  for (const n of nums) {
    selected.delete(branches[n - 1]);
  }
  return [...selected];
}

async function main() {
  const program = new Command();

  program
    .name("branchprune")
    .description("Zero-config safe git branch cleanup")
    .version("1.0.0")
    .option("--dry-run", "Preview branches to delete without deleting", false)
    .option("--remote", "Also clean up remote-tracking branches", false)
    .option("--force", "Skip confirmation prompt", false)
    .action(async (opts) => {
      // Verify we're in a git repo
      if (run("git rev-parse --git-dir 2>/dev/null") === "") {
        console.error(`${c.red}Error: Not a git repository${c.reset}`);
        process.exit(1);
      }

      const defaultBranch = detectDefaultBranch();
      const currentBranch = getCurrentBranch();
      const protectedBranches = new Set(["main", "master", "develop", currentBranch]);

      console.log(`\n${c.bold}gitprune${c.reset} — safe branch cleanup`);
      console.log(`${c.dim}Default branch: ${defaultBranch} | Current: ${currentBranch}${c.reset}\n`);

      // Local branches
      const allMerged = getMergedBranches(defaultBranch);
      const localCandidates = allMerged.filter((b) => !protectedBranches.has(b));

      if (localCandidates.length === 0 && !opts.remote) {
        console.log(`${c.green}✓ No merged branches to clean up${c.reset}`);
        return;
      }

      // Show local candidates
      if (localCandidates.length > 0) {
        console.log(`${c.yellow}Merged local branches:${c.reset}`);
        for (const branch of localCandidates) {
          const lastCommit = run(`git log -1 --format="%cr" ${branch} 2>/dev/null`);
          console.log(`  ${c.dim}•${c.reset} ${branch}  ${c.dim}(${lastCommit})${c.reset}`);
        }
        console.log();
      }

      // Remote branches
      let remoteCandidates: string[] = [];
      if (opts.remote) {
        // Check if we have a remote
        if (run("git remote").length === 0) {
          console.log(`${c.yellow}No remote configured, skipping remote cleanup${c.reset}\n`);
        } else {
          remoteCandidates = getRemoteMergedBranches(defaultBranch)
            .filter((b) => !protectedBranches.has(b));

          if (remoteCandidates.length > 0) {
            console.log(`${c.yellow}Merged remote branches:${c.reset}`);
            for (const branch of remoteCandidates) {
              console.log(`  ${c.dim}•${c.reset} ${branch}`);
            }
            console.log();
          }
        }
      }

      if (opts.dryRun) {
        console.log(`${c.blue}--dry-run${c.reset} No branches deleted.`);
        console.log(`${c.dim}Would delete: ${[...localCandidates, ...remoteCandidates].join(", ") || "none"}${c.reset}`);
        return;
      }

      // Interactive confirmation
      let toDeleteLocal: string[] = [];
      if (localCandidates.length > 0) {
        if (opts.force) {
          toDeleteLocal = localCandidates;
        } else {
          toDeleteLocal = await promptSelect(localCandidates);
        }
      }

      let toDeleteRemote: string[] = [];
      if (remoteCandidates.length > 0) {
        if (opts.force) {
          toDeleteRemote = remoteCandidates;
        } else if (toDeleteLocal.length > 0 || localCandidates.length === 0) {
          console.log(`${c.yellow}Merged remote branches:${c.reset}`);
          for (const branch of remoteCandidates) {
            console.log(`  ${c.dim}•${c.reset} ${branch}`);
          }
          toDeleteRemote = await promptSelect(remoteCandidates);
        }
      }

      // Delete local
      if (toDeleteLocal.length > 0) {
        console.log(`\n${c.bold}Deleting local branches...${c.reset}`);
        const { deleted, failed } = deleteLocalBranches(toDeleteLocal);
        for (const b of deleted) console.log(`  ${c.green}✓${c.reset} Deleted ${b}`);
        for (const b of failed) console.log(`  ${c.red}✗${c.reset} Failed to delete ${b}`);
      }

      // Delete remote
      if (toDeleteRemote.length > 0) {
        console.log(`\n${c.bold}Deleting remote branches...${c.reset}`);
        const { deleted, failed } = deleteRemoteBranches(toDeleteRemote);
        for (const b of deleted) console.log(`  ${c.green}✓${c.reset} Deleted origin/${b}`);
        for (const b of failed) console.log(`  ${c.red}✗${c.reset} Failed to delete origin/${b}`);
      }

      // Summary
      const totalDeleted = toDeleteLocal.length + toDeleteRemote.length;
      if (totalDeleted > 0) {
        console.log(`\n${c.green}${c.bold}✓ Done!${c.reset} Cleaned up ${totalDeleted} branch${totalDeleted > 1 ? "es" : ""}`);
      } else {
        console.log(`\n${c.dim}No branches deleted.${c.reset}`);
      }
    });

  program.parse();
}

main();
