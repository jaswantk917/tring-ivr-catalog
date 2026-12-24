#!/usr/bin/env node
/**
 * Validates catalog.json for Tring IVR Catalog:
 * - Valid JSON structure, digits, and action enums
 * - Hard privacy guard: rejects personal 10-digit Indian mobile numbers (6xxx-9xxx)
 * - Hard PII guard: rejects 4+ consecutive digits in any label or brand name
 */
import fs from "node:fs";
import path from "node:path";

const VALID_ACTIONS = new Set(["sub", "back", "main", "repeat", "agent"]);
const VALID_DIGITS = new Set(["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "#"]);
const PERSONAL_MOBILE_RE = /^[6-9]\d{9}$/;
const PII_DIGITS_RE = /[0-9०-९]{4,}/;

const catalogPath = path.resolve("catalog.json");
const raw = fs.readFileSync(catalogPath, "utf8");
const data = JSON.parse(raw);

const errors = [];
if (data.version !== 1) errors.push(`Expected version=1, got ${data.version}`);
if (!data.helplines || typeof data.helplines !== "object") {
  errors.push("Missing top-level helplines object");
}

const seenNumbers = new Set();
let count = 0;

for (const [number, entry] of Object.entries(data.helplines || {})) {
  count++;
  if (!/^\d{3,12}$/.test(number)) errors.push(`[${number}] Invalid normalized number`);
  if (PERSONAL_MOBILE_RE.test(number)) errors.push(`[${number}] Personal 10-digit mobile numbers are forbidden`);
  if (seenNumbers.has(number)) errors.push(`[${number}] Duplicate number`);
  seenNumbers.add(number);

  if (!entry.name || typeof entry.name !== "string" || entry.name.trim().length < 2) {
    errors.push(`[${number}] Missing or short helpline name`);
  } else if (PII_DIGITS_RE.test(entry.name)) {
    errors.push(`[${number}] Name contains 4+ consecutive digits: ${entry.name}`);
  }

  for (const alias of entry.aliases || []) {
    if (!/^\d{3,12}$/.test(alias)) errors.push(`[${number}] Invalid alias: ${alias}`);
    if (PERSONAL_MOBILE_RE.test(alias)) errors.push(`[${number}] Personal mobile alias forbidden: ${alias}`);
    if (seenNumbers.has(alias)) errors.push(`[${number}] Duplicate alias: ${alias}`);
    seenNumbers.add(alias);
  }

  if (typeof entry.confidence !== "number" || entry.confidence < 0.1 || entry.confidence > 1.0) {
    errors.push(`[${number}] Confidence out of range 0.1..1.0: ${entry.confidence}`);
  }

  for (const [p, opts] of Object.entries(entry.paths || {})) {
    if (p.length > 8 || !/^[0-9*#]*$/.test(p)) errors.push(`[${number}] Invalid path "${p}"`);
    if (!Array.isArray(opts) || opts.length === 0) errors.push(`[${number}] Empty options at path "${p}"`);
    const digits = new Set();
    for (const opt of opts) {
      if (!VALID_DIGITS.has(opt.d)) errors.push(`[${number}] Invalid digit "${opt.d}" at path "${p}"`);
      if (digits.has(opt.d)) errors.push(`[${number}] Duplicate digit "${opt.d}" at path "${p}"`);
      digits.add(opt.d);
      if (!opt.l || typeof opt.l !== "string" || opt.l.trim().length < 2) {
        errors.push(`[${number}] Invalid label at path "${p}" digit "${opt.d}"`);
      }
      if (PII_DIGITS_RE.test(opt.l || "")) {
        errors.push(`[${number}] Label contains 4+ digits (PII) at path "${p}": ${opt.l}`);
      }
      if (!VALID_ACTIONS.has(opt.a)) {
        errors.push(`[${number}] Invalid action "${opt.a}" at path "${p}" digit "${opt.d}"`);
      }
    }
  }
}

if (errors.length > 0) {
  console.error("Catalog validation FAILED:\n" + errors.map((e) => "  - " + e).join("\n"));
  process.exit(1);
}

console.log(`Catalog validation PASSED: ${count} primary helplines (${seenNumbers.size} total numbers including aliases).`);
