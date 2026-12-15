import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(process.cwd(), "packages", "core", "src");
const forbidden = [
  /\bprocess\.platform\b/,
  /\bnode:os\b/,
  /from\s+["']os["']/,
  /\bnode:child_process\b/,
  /from\s+["']child_process["']/,
  /\belectron\b/,
];

function walk(dir) {
  const files = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else if (name.endsWith(".ts")) files.push(full);
  }
  return files;
}

const violations = [];
for (const file of walk(root)) {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");
  lines.forEach((line, idx) => {
    for (const re of forbidden) {
      if (re.test(line)) {
        violations.push(`${file}:${idx + 1}: matched ${re}`);
      }
    }
  });
}

if (violations.length > 0) {
  console.error("packages/core/src must remain platform-independent:");
  for (const v of violations) console.error("  -", v);
  process.exit(1);
}

console.log("OK: packages/core/src contains zero platform-specific imports or branches.");
