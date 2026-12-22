import type { ProcessRow } from "./processes";

export type QueryPredicate = (row: ProcessRow) => boolean;
export type QueryResult = { predicate: QueryPredicate; error: string | null };
type NumericField = "cpu" | "memory" | "virtualMemory" | "readBytesPerSec" | "writtenBytesPerSec" | "pid";
const aliases: Record<string, NumericField> = {
  cpu: "cpu", mem: "memory", memory: "memory", ram: "memory",
  virtual: "virtualMemory", vm: "virtualMemory",
  read: "readBytesPerSec", write: "writtenBytesPerSec", pid: "pid",
};
const units: Record<string, number> = {
  "": 1, b: 1, kb: 1_000, mb: 1_000_000, gb: 1_000_000_000,
  tb: 1_000_000_000_000, kib: 1024, mib: 1024 ** 2,
  gib: 1024 ** 3, tib: 1024 ** 4,
};
const comparison = /^(cpu|mem|memory|ram|virtual|vm|read|write|pid)(>=|<=|>|<|=)(\d+(?:\.\d+)?)(%|[kmgt]i?b)?$/i;
const fields = /^(name|path|exe|pid):(.+)$/i;

function tokenize(query: string): string[] {
  // Quoted terms preserve spaces; otherwise whitespace is implicit AND.
  const matches = query.match(/(?:[^\s"]|"[^"]*")+/g);
  return matches ?? [];
}
function stripQuotes(token: string): string {
  return token.replace(/^"|"$/g, "").replace(/"/g, "");
}
function compileTerm(token: string): QueryPredicate | string {
  const numeric = comparison.exec(token);
  if (numeric) {
    const [, key, op, number, rawUnit = ""] = numeric;
    const field = aliases[key.toLowerCase()];
    const unit = rawUnit.toLowerCase();
    if (unit === "%" && field !== "cpu") return "Only CPU supports %: " + token;
    if (field === "cpu" && unit && unit !== "%") return "CPU expects a percentage: " + token;
    if (field === "pid" && unit) return "PID cannot have a unit: " + token;
    if (unit !== "%" && !(unit in units)) return "Unknown numeric unit: " + token;
    const threshold = Number(number) * (unit === "%" ? 1 : units[unit]);
    if (!Number.isFinite(threshold)) return "Invalid numerical threshold: " + token;
    return row => {
      const value = row[field];
      switch (op) {
        case ">": return value > threshold;
        case ">=": return value >= threshold;
        case "<": return value < threshold;
        case "<=": return value <= threshold;
        default: return value === threshold;
      }
    };
  }
  if (/^(cpu|mem|memory|ram|virtual|vm|read|write|pid)[<>]=?/i.test(token)) {
    return "Invalid numeric filter: " + token;
  }
  const colon = fields.exec(token);
  if (colon) {
    const field = colon[1].toLowerCase();
    const needle = stripQuotes(colon[2]).toLocaleLowerCase();
    if (!needle) return "Empty field query: " + token;
    if (field === "pid") return row => String(row.pid).includes(needle);
    if (field === "path" || field === "exe") return row => (row.executable ?? "").toLocaleLowerCase().includes(needle);
    return row => row.name.toLocaleLowerCase().includes(needle);
  }
  if (/^[a-z]+:/i.test(token)) return "Unsupported field query: " + token;
  const needle = stripQuotes(token).toLocaleLowerCase();
  if (!needle) return () => true;
  return row => row.name.toLocaleLowerCase().includes(needle) ||
    String(row.pid).includes(needle) ||
    (row.executable?.toLocaleLowerCase().includes(needle) ?? false);
}

/** Query clauses are AND by default; OR divides clause groups; a -term negates it. */
export function compileProcessQuery(text: string): QueryResult {
  const raw = tokenize(text.trim());
  const tokens: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    // Accept both cpu>10% and the natural, readable cpu > 10%.
    if (/^-?(cpu|mem|memory|ram|virtual|vm|read|write|pid)$/i.test(raw[i]) &&
        /^(>=|<=|>|<|=)$/.test(raw[i + 1] ?? "") && raw[i + 2]) {
      tokens.push(raw[i] + raw[i + 1] + raw[i + 2]);
      i += 2;
    } else {
      tokens.push(raw[i]);
    }
  }
  if (!tokens.length) return { predicate: () => true, error: null };
  if (tokens.length > 32 || text.length > 2048) {
    return { predicate: () => false, error: "Query exceeds the 32-term / 2048-character limit" };
  }
  const groups: QueryPredicate[][] = [[]];
  for (const token of tokens) {
    if (/^OR$/i.test(token) || token === "|") {
      if (!groups[groups.length - 1].length) return { predicate: () => false, error: "Empty OR expression" };
      groups.push([]);
      continue;
    }
    const negated = token.startsWith("-") && token.length > 1;
    const term = compileTerm(negated ? token.slice(1) : token);
    if (typeof term === "string") return { predicate: () => false, error: term };
    groups[groups.length - 1].push(negated ? row => !term(row) : term);
  }
  if (!groups[groups.length - 1].length) return { predicate: () => false, error: "Trailing OR expression" };
  // The predicate runs for every process on every observation. Avoid nested
  // callback allocation, and specialize the overwhelmingly common single term.
  if(groups.length===1&&groups[0].length===1)return {predicate:groups[0][0],error:null};
  return {predicate:row=>{
    for(const terms of groups){
      let matched=true;
      for(const term of terms)if(!term(row)){matched=false;break;}
      if(matched)return true;
    }
    return false;
  },error:null};
}
