import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const CLIENT_SOURCE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]);

const CLIENT_RESOLVE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

const JS_TO_TS_EXT_MAP = {
  ".js": [".ts", ".tsx", ".js"],
  ".jsx": [".tsx", ".jsx"],
  ".mjs": [".mts", ".mjs"],
  ".cjs": [".cts", ".cjs"],
};

const CLIENT_LAYERS = new Set([
  "types",
  "ports",
  "abilities",
  "activities",
  "presentation",
  "adapters",
]);

const CLIENT_LAYER_LIST = [
  "types",
  "ports",
  "abilities",
  "activities",
  "presentation",
  "adapters",
];

/**
 * Allowed client layer dependency matrix matching app/eslint.config.js.
 * `null` means unrestricted across client layers (used for composition entrypoints).
 */
const CLIENT_ALLOWED_LAYER_TARGETS = {
  types: new Set(["types"]),
  ports: new Set(["types", "ports"]),
  abilities: new Set(["types", "ports", "abilities"]),
  activities: new Set(["types", "ports", "abilities", "activities"]),
  presentation: new Set(["types", "ports", "abilities", "activities", "presentation"]),
  adapters: new Set(["types", "ports", "abilities", "adapters"]),
  entrypoint: null,
  other: null,
};

const CLIENT_ENTRYPOINTS = new Set(["main.ts", "settings/main.ts", "settings.ts"]);
const CLIENT_ENTRYPOINT_STEMS = new Set(["main", "settings/main", "settings"]);

const BACKEND_REQUIRED_LAYERS = ["domain", "providers", "application"];

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isDirectory(dirPath) {
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function collectFiles(rootDir, predicate) {
  const results = [];
  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === ".git" ||
        entry.name === "target"
      ) {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && predicate(fullPath, entry.name)) {
        results.push(fullPath);
      }
    }
  }
  walk(rootDir);
  return results;
}

function isClientSourceFile(fileName) {
  if (
    fileName.endsWith(".d.ts") ||
    fileName.endsWith(".d.mts") ||
    fileName.endsWith(".d.cts")
  ) {
    return false;
  }
  return CLIENT_SOURCE_EXTENSIONS.has(path.extname(fileName));
}

function isClientEntrypointRelPath(relPosixPath) {
  const normalized = relPosixPath.replace(/\/+$/, "");
  if (CLIENT_ENTRYPOINTS.has(normalized) || CLIENT_ENTRYPOINT_STEMS.has(normalized)) {
    return true;
  }
  const stem = normalized.replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "");
  return CLIENT_ENTRYPOINT_STEMS.has(stem);
}

function classifyClientLayer(relPosixPath) {
  if (isClientEntrypointRelPath(relPosixPath)) {
    return "entrypoint";
  }
  const firstSegment = relPosixPath.split("/")[0];
  if (CLIENT_LAYERS.has(firstSegment)) {
    return firstSegment;
  }
  return "other";
}

function stripSpecifierQueryAndHash(specifier) {
  const idx = specifier.search(/[?#]/);
  return idx === -1 ? specifier : specifier.slice(0, idx);
}

function isTauriPackageSpecifier(specifier, stripQuery = true) {
  const clean = stripQuery ? stripSpecifierQueryAndHash(specifier) : specifier;
  return clean === "@tauri-apps" || clean.startsWith("@tauri-apps/");
}

function expandGlobBraces(pattern) {
  const results = [];
  function expand(pat) {
    let start = -1;
    let depth = 0;
    let commas = [];
    for (let i = 0; i < pat.length; i += 1) {
      const ch = pat[i];
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === "{") {
        if (depth === 0) {
          start = i;
          commas = [];
        }
        depth += 1;
      } else if (ch === "," && depth === 1) {
        commas.push(i);
      } else if (ch === "}") {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          const prefix = pat.slice(0, start);
          const suffix = pat.slice(i + 1);
          const inner = pat.slice(start + 1, i);
          if (commas.length === 0) {
            expand(prefix + inner + suffix);
            return;
          }
          const cleanParts = [];
          let cursor = start + 1;
          for (const cIdx of commas) {
            cleanParts.push(pat.slice(cursor, cIdx));
            cursor = cIdx + 1;
          }
          cleanParts.push(pat.slice(cursor, i));
          for (const alt of cleanParts) {
            expand(prefix + alt + suffix);
          }
          return;
        }
      }
    }
    results.push(pat);
  }
  expand(pattern);
  return results;
}

function globToRegExp(globPosix) {
  const normalized = globPosix.replace(/^\.\//, "");
  let re = "^";
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === "*") {
      if (normalized[i + 1] === "*") {
        if (normalized[i + 2] === "/") {
          re += "(?:.+/)?";
          i += 3;
        } else {
          re += ".*";
          i += 2;
        }
      } else {
        re += "[^/]*";
        i += 1;
      }
    } else if (ch === "?") {
      re += "[^/]";
      i += 1;
    } else if (ch === "[") {
      let j = i + 1;
      if (normalized[j] === "!" || normalized[j] === "^") j += 1;
      if (normalized[j] === "]") j += 1;
      while (j < normalized.length && normalized[j] !== "]") {
        if (normalized[j] === "\\" && j + 1 < normalized.length) j += 1;
        j += 1;
      }
      if (j < normalized.length && normalized[j] === "]") {
        const inner = normalized.slice(i + 1, j);
        const negated = inner.startsWith("!") || inner.startsWith("^");
        const body = negated ? inner.slice(1) : inner;
        re += negated ? `(?!/)[^${body}]` : `(?!/)[${body}]`;
        i = j + 1;
      } else {
        re += "\\[";
        i += 1;
      }
    } else if ("\\^$.|+(){}".includes(ch)) {
      re += `\\${ch}`;
      i += 1;
    } else {
      re += ch;
      i += 1;
    }
  }
  re += "$";
  return new RegExp(re);
}

function getProjectRootForSrc(srcRoot) {
  return path.basename(srcRoot) === "src" ? path.dirname(srcRoot) : srcRoot;
}

function resolveGlobBaseDir(fromFile, baseStr, srcRoot) {
  const cleanBase = stripSpecifierQueryAndHash(baseStr);
  const projectRoot = getProjectRootForSrc(srcRoot);
  if (
    cleanBase.startsWith("./") ||
    cleanBase.startsWith("../") ||
    cleanBase === "." ||
    cleanBase === ".."
  ) {
    return path.resolve(path.dirname(fromFile), cleanBase);
  }
  if (cleanBase.startsWith("@/")) {
    return path.resolve(srcRoot, cleanBase.slice(2));
  }
  if (cleanBase === "/") {
    return projectRoot;
  }
  if (cleanBase.startsWith("/")) {
    return path.resolve(projectRoot, cleanBase.slice(1));
  }
  return path.resolve(path.dirname(fromFile), cleanBase);
}

function normalizeGlobPatternFromSrc(fromFile, rawPattern, srcRoot, baseDirAbs) {
  const isNegated = rawPattern.startsWith("!");
  const body = isNegated ? rawPattern.slice(1) : rawPattern;
  const expandedList = expandGlobBraces(body);
  const projectRoot = getProjectRootForSrc(srcRoot);
  const out = [];

  for (const pat of expandedList) {
    if (isTauriPackageSpecifier(pat, false)) {
      out.push({ isNegated, isTauri: true, outsideSrc: false, normalized: pat });
      continue;
    }

    let anchorAbs;
    let relPat;
    if (pat.startsWith("@/")) {
      anchorAbs = srcRoot;
      relPat = pat.slice(2);
    } else if (pat.startsWith("/")) {
      anchorAbs = projectRoot;
      relPat = pat.slice(1);
    } else {
      anchorAbs = baseDirAbs ?? path.dirname(fromFile);
      relPat = pat;
    }

    const anchorRelFromProject = toPosix(path.relative(projectRoot, anchorAbs));
    if (anchorRelFromProject.startsWith("../")) {
      out.push({ isNegated, isTauri: false, outsideSrc: true, normalized: pat });
      continue;
    }

    const joined = anchorRelFromProject ? `${anchorRelFromProject}/${relPat}` : relPat;
    let normalized = path.posix.normalize(joined).replace(/^\.\//, "");
    if (normalized === ".." || normalized.startsWith("../")) {
      out.push({ isNegated, isTauri: false, outsideSrc: true, normalized });
      continue;
    }

    if (path.basename(srcRoot) === "src") {
      if (normalized === "src") {
        normalized = "";
      } else if (normalized.startsWith("src/")) {
        normalized = normalized.slice("src/".length);
      } else if (!normalized.startsWith("*")) {
        // Explicit path inside projectRoot but outside src/ (e.g. tests/*.ts)
        out.push({ isNegated, isTauri: false, outsideSrc: false, nonSrcPath: true, normalized });
        continue;
      }
    } else {
      if (normalized === "src") {
        normalized = "";
      } else if (normalized.startsWith("src/")) {
        normalized = normalized.slice("src/".length);
      }
    }

    out.push({ isNegated, isTauri: false, outsideSrc: false, normalized });
  }

  return out;
}

function collectExprStringFragments(expr) {
  if (ts.isStringLiteralLike(expr)) {
    return [expr.text];
  }
  if (ts.isTemplateExpression(expr)) {
    return [expr.head.text, ...expr.templateSpans.map((s) => s.literal.text)];
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return [
      ...collectExprStringFragments(expr.left),
      ...collectExprStringFragments(expr.right),
    ];
  }
  if (ts.isParenthesizedExpression(expr)) {
    return collectExprStringFragments(expr.expression);
  }
  return [];
}

function extractLeadingStringPrefix(expr) {
  if (ts.isStringLiteralLike(expr)) {
    return expr.text;
  }
  if (ts.isTemplateExpression(expr)) {
    return expr.head.text;
  }
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return extractLeadingStringPrefix(expr.left);
  }
  if (ts.isParenthesizedExpression(expr)) {
    return extractLeadingStringPrefix(expr.expression);
  }
  return "";
}

function isImportMetaGlobCall(node) {
  if (!ts.isCallExpression(node)) return false;
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== "glob") {
    return false;
  }
  return (
    ts.isMetaProperty(callee.expression) &&
    callee.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  );
}

function getScriptKind(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".tsx") return ts.ScriptKind.TSX;
  if (ext === ".jsx") return ts.ScriptKind.JSX;
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function getPropertyNameText(propName) {
  if (ts.isIdentifier(propName) || ts.isStringLiteralLike(propName)) {
    return propName.text;
  }
  return null;
}

function inspectGlobOptions(optionsExpr, sourceFile) {
  if (!optionsExpr) {
    return { status: "none", base: null };
  }
  const expr = ts.isParenthesizedExpression(optionsExpr)
    ? optionsExpr.expression
    : optionsExpr;
  if (!ts.isObjectLiteralExpression(expr)) {
    return { status: "unsafe", base: null, raw: expr.getText(sourceFile) };
  }
  for (const prop of expr.properties) {
    if (ts.isSpreadAssignment(prop)) {
      return { status: "unsafe", base: null, raw: prop.getText(sourceFile) };
    }
    if (ts.isPropertyAssignment(prop)) {
      const name = getPropertyNameText(prop.name);
      if (name === "base") {
        const val = ts.isParenthesizedExpression(prop.initializer)
          ? prop.initializer.expression
          : prop.initializer;
        if (ts.isStringLiteralLike(val)) {
          return { status: "static", base: val.text };
        }
        return { status: "unsafe", base: null, raw: prop.getText(sourceFile) };
      }
    } else if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === "base") {
      return { status: "unsafe", base: null, raw: prop.getText(sourceFile) };
    }
  }
  return { status: "none", base: null };
}

/**
 * Extract static imports, re-exports, dynamic `import(...)`, type `import(...)`,
 * and `import.meta.glob(...)` references using the TypeScript Compiler AST.
 */
export function extractTsImports(source, fileName = "module.ts") {
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(fileName),
  );
  const references = [];

  function lineOf(node) {
    return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  }

  function classifyExprItem(expr) {
    if (ts.isParenthesizedExpression(expr)) {
      return classifyExprItem(expr.expression);
    }
    if (ts.isStringLiteralLike(expr)) {
      return { dynamic: false, specifier: expr.text };
    }
    return {
      dynamic: true,
      prefix: extractLeadingStringPrefix(expr),
      fragments: collectExprStringFragments(expr),
      raw: expr.getText(sourceFile),
    };
  }

  function pushDynamicExpr(expr, line, kind) {
    if (ts.isParenthesizedExpression(expr)) {
      pushDynamicExpr(expr.expression, line, kind);
      return;
    }
    if (ts.isArrayLiteralExpression(expr)) {
      for (const el of expr.elements) {
        if (ts.isSpreadElement(el)) {
          references.push({
            kind,
            dynamic: true,
            prefix: "",
            fragments: [],
            raw: el.getText(sourceFile),
            line,
          });
        } else {
          pushDynamicExpr(el, line, kind);
        }
      }
      return;
    }
    const item = classifyExprItem(expr);
    references.push({ kind, ...item, line });
  }

  function collectGlobItems(expr) {
    if (!expr) {
      return [{ dynamic: true, prefix: "", fragments: [], raw: "" }];
    }
    if (ts.isParenthesizedExpression(expr)) {
      return collectGlobItems(expr.expression);
    }
    if (ts.isArrayLiteralExpression(expr)) {
      return expr.elements.map((el) =>
        ts.isSpreadElement(el)
          ? { dynamic: true, prefix: "", fragments: [], raw: el.getText(sourceFile) }
          : classifyExprItem(el),
      );
    }
    return [classifyExprItem(expr)];
  }

  function visit(node) {
    if (ts.isImportDeclaration(node)) {
      if (ts.isStringLiteralLike(node.moduleSpecifier)) {
        references.push({
          kind: "static",
          dynamic: false,
          specifier: node.moduleSpecifier.text,
          line: lineOf(node),
        });
      }
      return;
    }

    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        references.push({
          kind: "re-export",
          dynamic: false,
          specifier: node.moduleSpecifier.text,
          line: lineOf(node),
        });
      }
      return;
    }

    if (ts.isImportEqualsDeclaration(node)) {
      if (
        ts.isExternalModuleReference(node.moduleReference) &&
        ts.isStringLiteralLike(node.moduleReference.expression)
      ) {
        references.push({
          kind: "static",
          dynamic: false,
          specifier: node.moduleReference.expression.text,
          line: lineOf(node),
        });
      }
      return;
    }

    if (ts.isImportTypeNode(node)) {
      const line = lineOf(node);
      if (ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
        references.push({
          kind: "type-import",
          dynamic: false,
          specifier: node.argument.literal.text,
          line,
        });
      } else {
        references.push({
          kind: "type-import",
          dynamic: true,
          prefix: "",
          fragments: [],
          raw: node.argument.getText(sourceFile),
          line,
        });
      }
    }

    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const line = lineOf(node);
      const firstArg = node.arguments[0];
      if (firstArg) {
        pushDynamicExpr(firstArg, line, "dynamic");
      } else {
        references.push({
          kind: "dynamic",
          dynamic: true,
          prefix: "",
          fragments: [],
          raw: node.getText(sourceFile),
          line,
        });
      }
    } else if (isImportMetaGlobCall(node)) {
      const line = lineOf(node);
      const globOptions = inspectGlobOptions(node.arguments[1], sourceFile);
      const items = collectGlobItems(node.arguments[0]);
      references.push({
        kind: "glob",
        items,
        globOptions,
        raw: node.getText(sourceFile),
        line,
      });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return references;
}

function resolveClientImport(fromFile, rawSpecifier, srcRoot) {
  const specifier = stripSpecifierQueryAndHash(rawSpecifier);
  let candidateBase = null;
  if (
    specifier.startsWith("./") ||
    specifier.startsWith("../") ||
    specifier === "." ||
    specifier === ".."
  ) {
    candidateBase = path.resolve(path.dirname(fromFile), specifier);
  } else if (specifier.startsWith("@/")) {
    candidateBase = path.resolve(srcRoot, specifier.slice(2));
  } else if (specifier.startsWith("/src/")) {
    candidateBase = path.resolve(srcRoot, specifier.slice("/src/".length));
  } else {
    return { resolvedFile: null, inferredRelPath: null };
  }

  const relFromRoot = toPosix(path.relative(srcRoot, candidateBase));
  const inferredRelPath = relFromRoot.startsWith("../") ? null : relFromRoot;

  if (isFile(candidateBase)) {
    return { resolvedFile: candidateBase, inferredRelPath };
  }

  const ext = path.extname(candidateBase);
  if (ext && JS_TO_TS_EXT_MAP[ext]) {
    const stem = candidateBase.slice(0, -ext.length);
    for (const replacement of JS_TO_TS_EXT_MAP[ext]) {
      if (isFile(stem + replacement)) {
        return { resolvedFile: stem + replacement, inferredRelPath };
      }
    }
  }

  for (const tryExt of CLIENT_RESOLVE_EXTENSIONS) {
    if (isFile(candidateBase + tryExt)) {
      return { resolvedFile: candidateBase + tryExt, inferredRelPath };
    }
  }

  for (const tryExt of CLIENT_RESOLVE_EXTENSIONS) {
    const indexCandidate = path.join(candidateBase, `index${tryExt}`);
    if (isFile(indexCandidate)) {
      return { resolvedFile: indexCandidate, inferredRelPath };
    }
  }

  return { resolvedFile: null, inferredRelPath };
}

function inferPrefixRelPath(fromFile, prefix, srcRoot) {
  const cleaned = stripSpecifierQueryAndHash(prefix);
  let targetAbs = null;
  if (
    cleaned.startsWith("./") ||
    cleaned.startsWith("../") ||
    cleaned === "." ||
    cleaned === ".."
  ) {
    targetAbs = path.resolve(path.dirname(fromFile), cleaned);
  } else if (cleaned.startsWith("@/")) {
    targetAbs = path.resolve(srcRoot, cleaned.slice(2));
  } else if (cleaned.startsWith("/src/")) {
    targetAbs = path.resolve(srcRoot, cleaned.slice("/src/".length));
  } else if (cleaned === "/src") {
    targetAbs = srcRoot;
  } else {
    return null;
  }

  const rel = toPosix(path.relative(srcRoot, targetAbs));
  return rel.startsWith("../") ? null : rel;
}

function findCycles(graph) {
  const state = new Map();
  const stack = [];
  const seenKeys = new Set();
  const cycles = [];

  const nodes = Array.from(graph.keys()).sort();

  function dfs(node) {
    state.set(node, 1);
    stack.push(node);

    const neighbors = Array.from(graph.get(node) ?? []).sort();
    for (const next of neighbors) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const idx = stack.indexOf(next);
        const rawCycle = stack.slice(idx);
        let minIdx = 0;
        for (let i = 1; i < rawCycle.length; i += 1) {
          if (rawCycle[i].localeCompare(rawCycle[minIdx]) < 0) {
            minIdx = i;
          }
        }
        const canonical = [...rawCycle.slice(minIdx), ...rawCycle.slice(0, minIdx)];
        const key = canonical.join(" -> ");
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          cycles.push([...canonical, canonical[0]]);
        }
      } else if (nextState === 0 && graph.has(next)) {
        dfs(next);
      }
    }

    stack.pop();
    state.set(node, 2);
  }

  for (const node of nodes) {
    if ((state.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }

  return cycles;
}

function validateClientTargetLayer({
  sourceLayer,
  relPath,
  line,
  kind,
  specifierDisplay,
  targetRelPath,
  violations,
}) {
  const targetLayer = classifyClientLayer(targetRelPath);

  if (targetLayer === "entrypoint") {
    if (sourceLayer !== "entrypoint") {
      violations.push({
        scope: "client",
        ruleId: "CLIENT_FORBIDDEN_ENTRYPOINT_IMPORT",
        file: `${relPath}:${line}`,
        target: `${specifierDisplay} -> ${targetRelPath}`,
        reason: `Layer '${sourceLayer}' (${kind}) must not reverse-import composition entrypoint '${targetRelPath}'.`,
        remediation:
          "Keep entrypoints (main.ts, settings/main.ts, settings.ts) as top-level composition roots only.",
      });
    }
    return;
  }

  if (targetLayer === "other") {
    return;
  }

  if (sourceLayer === "other") {
    if (targetLayer === "adapters") {
      violations.push({
        scope: "client",
        ruleId: "CLIENT_FORBIDDEN_LAYER_IMPORT",
        file: `${relPath}:${line}`,
        target: `${specifierDisplay} -> ${targetRelPath}`,
        reason: `Non-adapter module must not import from 'adapters/' (${kind}).`,
        remediation:
          "Depend on a port interface in src/ports/** and assemble concrete adapters in src/main.ts or src/settings/main.ts.",
      });
    }
    return;
  }

  const allowedTargets = CLIENT_ALLOWED_LAYER_TARGETS[sourceLayer];
  if (allowedTargets && !allowedTargets.has(targetLayer)) {
    violations.push({
      scope: "client",
      ruleId: "CLIENT_FORBIDDEN_LAYER_IMPORT",
      file: `${relPath}:${line}`,
      target: `${specifierDisplay} -> ${targetRelPath}`,
      reason: `Layer '${sourceLayer}' is forbidden from importing layer '${targetLayer}' (${kind}).`,
      remediation: `Allowed targets for '${sourceLayer}': [${Array.from(allowedTargets).join(", ")}].`,
    });
  }
}

function evaluateGlobReference({
  ref,
  filePath,
  relPath,
  sourceLayer,
  resolvedRoot,
  allClientRelPaths,
  allClientRelPathsSet,
  graph,
  violations,
}) {
  const { items, globOptions, raw, line } = ref;
  let baseDirAbs = null;

  if (globOptions?.status === "unsafe") {
    if (sourceLayer !== "entrypoint") {
      violations.push({
        scope: "client",
        ruleId: "CLIENT_UNSAFE_DYNAMIC_IMPORT",
        file: `${relPath}:${line}`,
        target: raw,
        reason:
          "import.meta.glob options contain non-static base or spread options that cannot be statically verified.",
        remediation:
          "Use a static string literal for `base` or keep import.meta.glob inside allowed layers.",
      });
    }
    return;
  }

  if (globOptions?.status === "static" && globOptions.base !== null) {
    if (isTauriPackageSpecifier(globOptions.base)) {
      if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
        violations.push({
          scope: "client",
          ruleId: "CLIENT_FORBIDDEN_TAURI_IMPORT",
          file: `${relPath}:${line}`,
          target: raw,
          reason: `Layer '${sourceLayer}' must not glob '@tauri-apps/*' via base option.`,
          remediation: "Move Tauri SDK usage into src/adapters/** or composition entrypoints.",
        });
      }
      return;
    }
    baseDirAbs = resolveGlobBaseDir(filePath, globOptions.base, resolvedRoot);
    const projectRoot = getProjectRootForSrc(resolvedRoot);
    const baseRelFromProject = toPosix(path.relative(projectRoot, baseDirAbs));
    if (baseRelFromProject.startsWith("../")) {
      if (sourceLayer !== "entrypoint") {
        violations.push({
          scope: "client",
          ruleId: "CLIENT_UNSAFE_DYNAMIC_IMPORT",
          file: `${relPath}:${line}`,
          target: raw,
          reason: "import.meta.glob `base` resolves outside project root.",
          remediation: "Keep import.meta.glob `base` scoped within allowed src/ layers.",
        });
      }
      return;
    }
  }

  const positivePatterns = [];
  const negativePatterns = [];

  for (const item of items) {
    if (item.dynamic) {
      const joined = item.fragments.join("");
      if (
        isTauriPackageSpecifier(item.prefix, false) ||
        item.fragments.some((f) => f.includes("@tauri-apps")) ||
        joined.includes("@tauri-apps")
      ) {
        if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
          violations.push({
            scope: "client",
            ruleId: "CLIENT_FORBIDDEN_TAURI_IMPORT",
            file: `${relPath}:${line}`,
            target: raw,
            reason: `Layer '${sourceLayer}' (glob) must not dynamically match '@tauri-apps/*'.`,
            remediation: "Move Tauri SDK usage into src/adapters/** or composition entrypoints.",
          });
        }
        continue;
      }
      if (sourceLayer !== "entrypoint") {
        violations.push({
          scope: "client",
          ruleId: "CLIENT_UNSAFE_DYNAMIC_IMPORT",
          file: `${relPath}:${line}`,
          target: item.raw || raw,
          reason: `Non-literal glob pattern '${item.raw || raw}' in layer '${sourceLayer}' cannot be statically verified.`,
          remediation: "Use static string literals for import.meta.glob patterns.",
        });
      }
      return;
    }

    const normalizedEntries = normalizeGlobPatternFromSrc(
      filePath,
      item.specifier,
      resolvedRoot,
      baseDirAbs,
    );
    for (const entry of normalizedEntries) {
      if (entry.isTauri) {
        if (!entry.isNegated && sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
          violations.push({
            scope: "client",
            ruleId: "CLIENT_FORBIDDEN_TAURI_IMPORT",
            file: `${relPath}:${line}`,
            target: raw,
            reason: `Layer '${sourceLayer}' must not glob '@tauri-apps/*'.`,
            remediation: "Move Tauri SDK usage into src/adapters/** or composition entrypoints.",
          });
        }
        continue;
      }
      if (entry.outsideSrc) {
        if (!entry.isNegated && sourceLayer !== "entrypoint") {
          violations.push({
            scope: "client",
            ruleId: "CLIENT_UNSAFE_DYNAMIC_IMPORT",
            file: `${relPath}:${line}`,
            target: raw,
            reason: `Glob pattern '${item.specifier}' resolves outside project root.`,
            remediation: "Keep import.meta.glob scoped within src/.",
          });
        }
        continue;
      }
      if (entry.nonSrcPath) {
        continue;
      }
      const regex = globToRegExp(entry.normalized);
      if (entry.isNegated) {
        negativePatterns.push({ normalized: entry.normalized, regex });
      } else {
        positivePatterns.push({ normalized: entry.normalized, regex });
      }
    }
  }

  if (positivePatterns.length === 0) return;

  // Build candidate set: real files in srcRoot + synthetic probes for any empty/absent layer/entrypoint
  const presentLayers = new Set(allClientRelPaths.map((p) => classifyClientLayer(p)));
  const candidatePaths = [...allClientRelPaths];
  for (const layer of CLIENT_LAYER_LIST) {
    if (!presentLayers.has(layer)) {
      candidatePaths.push(`${layer}/__probe__.ts`);
    }
  }
  for (const ep of CLIENT_ENTRYPOINTS) {
    if (!allClientRelPaths.includes(ep)) {
      candidatePaths.push(ep);
    }
  }

  const matched = new Set();
  for (const candidate of candidatePaths) {
    if (candidate === relPath) continue;
    const isPositive = positivePatterns.some((p) => p.regex.test(candidate));
    if (!isPositive) continue;
    const isNegated = negativePatterns.some((n) => n.regex.test(candidate));
    if (isNegated) continue;
    matched.add(candidate);
  }

  // Record real matched module edges in the dependency graph for cycle detection
  for (const targetRelPath of matched) {
    if (allClientRelPathsSet.has(targetRelPath)) {
      graph.get(relPath).add(targetRelPath);
    }
  }

  // Track one violation per (targetLayer or entrypoint) so diagnostics stay concise
  const reportedLayers = new Set();
  for (const targetRelPath of matched) {
    const targetLayer = classifyClientLayer(targetRelPath);
    const dedupKey = targetLayer === "entrypoint" ? targetRelPath : targetLayer;
    if (reportedLayers.has(dedupKey)) continue;
    const prevCount = violations.length;
    validateClientTargetLayer({
      sourceLayer,
      relPath,
      line,
      kind: "glob",
      specifierDisplay: raw,
      targetRelPath,
      violations,
    });
    if (violations.length > prevCount) {
      reportedLayers.add(dedupKey);
    }
  }
}

/**
 * Check client 4-layer architecture boundaries and circular dependencies.
 */
export function checkClientArchitecture(srcRoot) {
  const resolvedRoot = path.resolve(srcRoot);
  const violations = [];
  const layerCounts = {
    types: 0,
    ports: 0,
    abilities: 0,
    activities: 0,
    presentation: 0,
    adapters: 0,
    entrypoint: 0,
    other: 0,
  };

  if (!isDirectory(resolvedRoot)) {
    violations.push({
      scope: "client",
      ruleId: "CLIENT_MISSING_ROOT",
      file: toPosix(resolvedRoot),
      target: resolvedRoot,
      reason: "Client source root directory does not exist.",
      remediation: "Provide a valid client src/ directory containing TypeScript/JavaScript sources.",
    });
    return {
      ok: false,
      scope: "client",
      root: resolvedRoot,
      scannedFiles: 0,
      layerCounts,
      violations,
    };
  }

  const files = collectFiles(resolvedRoot, (_, name) => isClientSourceFile(name));
  if (files.length === 0) {
    violations.push({
      scope: "client",
      ruleId: "CLIENT_ZERO_FILES",
      file: toPosix(resolvedRoot),
      target: "0 files",
      reason:
        "Client source directory contains 0 TypeScript/JavaScript source files (anti-false-green guard).",
      remediation: "Ensure client source files exist under src/ before running architecture checks.",
    });
    return {
      ok: false,
      scope: "client",
      root: resolvedRoot,
      scannedFiles: 0,
      layerCounts,
      violations,
    };
  }

  const allClientRelPaths = files.map((f) => toPosix(path.relative(resolvedRoot, f)));
  const allClientRelPathsSet = new Set(allClientRelPaths);
  const graph = new Map();

  for (const filePath of files) {
    const relPath = toPosix(path.relative(resolvedRoot, filePath));
    const sourceLayer = classifyClientLayer(relPath);
    layerCounts[sourceLayer] += 1;
    if (!graph.has(relPath)) {
      graph.set(relPath, new Set());
    }

    const source = fs.readFileSync(filePath, "utf8");
    const refs = extractTsImports(source, relPath);

    for (const ref of refs) {
      if (ref.kind === "glob") {
        evaluateGlobReference({
          ref,
          filePath,
          relPath,
          sourceLayer,
          resolvedRoot,
          allClientRelPaths,
          allClientRelPathsSet,
          graph,
          violations,
        });
        continue;
      }

      if (!ref.dynamic) {
        const specifier = ref.specifier;

        if (isTauriPackageSpecifier(specifier)) {
          if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
            violations.push({
              scope: "client",
              ruleId: "CLIENT_FORBIDDEN_TAURI_IMPORT",
              file: `${relPath}:${ref.line}`,
              target: specifier,
              reason: `Layer '${sourceLayer}' (${ref.kind} import) must not depend directly on '@tauri-apps/*'.`,
              remediation:
                "Move Tauri SDK usage into src/adapters/** behind a src/ports/** interface, or wire it in src/main.ts / src/settings/main.ts.",
            });
          }
          continue;
        }

        const { resolvedFile, inferredRelPath } = resolveClientImport(
          filePath,
          specifier,
          resolvedRoot,
        );

        let targetRelPath = null;
        if (resolvedFile) {
          const rel = toPosix(path.relative(resolvedRoot, resolvedFile));
          if (!rel.startsWith("../")) {
            targetRelPath = rel;
            graph.get(relPath).add(targetRelPath);
          }
        } else if (inferredRelPath) {
          targetRelPath = inferredRelPath;
        }

        if (!targetRelPath) continue;

        validateClientTargetLayer({
          sourceLayer,
          relPath,
          line: ref.line,
          kind: `${ref.kind} import`,
          specifierDisplay: specifier,
          targetRelPath,
          violations,
        });
        continue;
      }

      // Dynamic / interpolated import(...)
      const { prefix, fragments, raw, line, kind } = ref;
      const joinedFragments = fragments.join("");
      const mentionsTauri =
        isTauriPackageSpecifier(prefix) ||
        fragments.some((f) => f.includes("@tauri-apps")) ||
        joinedFragments.includes("@tauri-apps");

      if (mentionsTauri) {
        if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
          violations.push({
            scope: "client",
            ruleId: "CLIENT_FORBIDDEN_TAURI_IMPORT",
            file: `${relPath}:${line}`,
            target: raw,
            reason: `Layer '${sourceLayer}' (${kind}) must not dynamically import '@tauri-apps/*'.`,
            remediation:
              "Move Tauri SDK usage into src/adapters/** behind a src/ports/** interface.",
          });
        }
        continue;
      }

      const prefixRel = inferPrefixRelPath(filePath, prefix, resolvedRoot);
      if (prefixRel !== null && prefixRel !== "") {
        const prevCount = violations.length;
        validateClientTargetLayer({
          sourceLayer,
          relPath,
          line,
          kind: `dynamic ${kind}`,
          specifierDisplay: raw,
          targetRelPath: prefixRel,
          violations,
        });
        if (violations.length > prevCount) {
          continue;
        }
      }

      if (sourceLayer !== "entrypoint") {
        const prefixTargetLayer = prefixRel ? classifyClientLayer(prefixRel) : "other";
        const staysWithinSafeSubtree =
          prefixRel !== null &&
          prefixRel !== "" &&
          prefixTargetLayer === sourceLayer &&
          !isClientEntrypointRelPath(prefixRel);

        if (!staysWithinSafeSubtree) {
          violations.push({
            scope: "client",
            ruleId: "CLIENT_UNSAFE_DYNAMIC_IMPORT",
            file: `${relPath}:${line}`,
            target: raw,
            reason: `Non-literal ${kind} expression '${raw}' in layer '${sourceLayer}' cannot be statically verified against layer boundaries.`,
            remediation:
              "Use static string-literal imports within allowed layers, or wire dynamic loading inside src/main.ts / src/settings/main.ts.",
          });
        }
      }
    }
  }

  for (const cycle of findCycles(graph)) {
    violations.push({
      scope: "client",
      ruleId: "CLIENT_CIRCULAR_DEPENDENCY",
      file: cycle[0],
      target: cycle.join(" -> "),
      reason: `Circular module dependency detected: ${cycle.join(" -> ")}.`,
      remediation:
        "Break the cycle by extracting shared contracts into src/types/** or src/ports/**, or moving orchestration upward.",
    });
  }

  return {
    ok: violations.length === 0,
    scope: "client",
    root: resolvedRoot,
    scannedFiles: files.length,
    layerCounts,
    violations,
  };
}

/**
 * Tokenize Rust source while skipping comments/strings/chars and stripping `r#`
 * raw identifier prefixes, recording exact 1-based line numbers on every token.
 */
function tokenizeRust(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;

  while (i < len) {
    const ch = source[i];

    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }

    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i += 1;
      continue;
    }

    // Nested block comment
    if (ch === "/" && source[i + 1] === "*") {
      let depth = 1;
      i += 2;
      while (i < len && depth > 0) {
        if (source[i] === "/" && source[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (source[i] === "*" && source[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          if (source[i] === "\n") line += 1;
          i += 1;
        }
      }
      continue;
    }

    // Raw string literals: r"...", r#"..."#, br#"..."#, cr#"..."#
    const prevCh = i > 0 ? source[i - 1] : "";
    const isRawStringStart =
      !/[A-Za-z0-9_]/.test(prevCh) &&
      ((ch === "r" && (source[i + 1] === '"' || source[i + 1] === "#")) ||
        ((ch === "b" || ch === "c") &&
          source[i + 1] === "r" &&
          (source[i + 2] === '"' || source[i + 2] === "#")));

    if (isRawStringStart) {
      let cursor = ch === "r" ? i + 1 : i + 2;
      let hashes = 0;
      while (cursor < len && source[cursor] === "#") {
        hashes += 1;
        cursor += 1;
      }
      if (source[cursor] === '"') {
        const startLine = line;
        const endMarker = '"' + "#".repeat(hashes);
        cursor += 1;
        while (cursor < len) {
          if (source.startsWith(endMarker, cursor)) {
            cursor += endMarker.length;
            break;
          }
          if (source[cursor] === "\n") line += 1;
          cursor += 1;
        }
        tokens.push({ type: "string", value: '""', line: startLine });
        i = cursor;
        continue;
      }
    }

    // Raw identifier: r#ident (strip `r#` prefix and mark `isRaw: true`)
    if (
      ch === "r" &&
      source[i + 1] === "#" &&
      !/[A-Za-z0-9_]/.test(prevCh) &&
      /[A-Za-z_]/.test(source[i + 2] ?? "")
    ) {
      const startLine = line;
      let end = i + 3;
      while (end < len && /[A-Za-z0-9_]/.test(source[end])) end += 1;
      tokens.push({
        type: "ident",
        value: source.slice(i + 2, end),
        isRaw: true,
        line: startLine,
      });
      i = end;
      continue;
    }

    // Char / byte literal vs lifetime
    if (ch === "'") {
      if (source[i + 1] === "\\") {
        let j = i + 2;
        while (j < len && j < i + 8 && source[j] !== "\n") {
          if (source[j] === "'") {
            tokens.push({ type: "char", value: "' '", line });
            i = j + 1;
            j = -1;
            break;
          }
          j += 1;
        }
        if (j === -1) continue;
      } else if (i + 2 < len && source[i + 1] !== "\n" && source[i + 2] === "'") {
        tokens.push({ type: "char", value: "' '", line });
        i += 3;
        continue;
      }
      tokens.push({ type: "punct", value: "'", line });
      i += 1;
      continue;
    }

    // Normal / byte / c string literal "..."
    if (ch === '"' || ((ch === "b" || ch === "c") && source[i + 1] === '"' && !/[A-Za-z0-9_]/.test(prevCh))) {
      const startLine = line;
      i = ch === '"' ? i + 1 : i + 2;
      while (i < len) {
        const c = source[i];
        if (c === "\\") {
          if (i + 1 < len) {
            if (source[i + 1] === "\n") line += 1;
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        if (c === '"') {
          i += 1;
          break;
        }
        if (c === "\n") line += 1;
        i += 1;
      }
      tokens.push({ type: "string", value: '""', line: startLine });
      continue;
    }

    // `::` path separator
    if (ch === ":" && source[i + 1] === ":") {
      tokens.push({ type: "punct", value: "::", line });
      i += 2;
      continue;
    }

    // Identifiers
    if (/[A-Za-z_]/.test(ch)) {
      const startLine = line;
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_]/.test(source[end])) end += 1;
      tokens.push({
        type: "ident",
        value: source.slice(i, end),
        isRaw: false,
        line: startLine,
      });
      i = end;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch)) {
      const startLine = line;
      let end = i + 1;
      while (end < len && /[A-Za-z0-9_.]/.test(source[end])) end += 1;
      tokens.push({ type: "number", value: source.slice(i, end), line: startLine });
      i = end;
      continue;
    }

    tokens.push({ type: "punct", value: ch, line });
    i += 1;
  }

  return tokens;
}

/**
 * Remove exact `#[cfg(test)]` items from the token stream without affecting
 * subsequent production tokens outside their `{ ... }` or `;` span.
 */
function stripCfgTestTokens(tokens) {
  const out = [];
  let i = 0;

  while (i < tokens.length) {
    if (
      tokens[i].value === "#" &&
      tokens[i + 1]?.value === "[" &&
      tokens[i + 2]?.type === "ident" &&
      tokens[i + 2].value === "cfg" &&
      tokens[i + 3]?.value === "(" &&
      tokens[i + 4]?.type === "ident" &&
      tokens[i + 4].value === "test" &&
      tokens[i + 5]?.value === ")" &&
      tokens[i + 6]?.value === "]"
    ) {
      let cursor = i + 7;
      // Skip stacked attributes #[...]
      while (
        cursor < tokens.length &&
        tokens[cursor].value === "#" &&
        tokens[cursor + 1]?.value === "["
      ) {
        let bDepth = 1;
        cursor += 2;
        while (cursor < tokens.length && bDepth > 0) {
          if (tokens[cursor].value === "[") bDepth += 1;
          else if (tokens[cursor].value === "]") bDepth -= 1;
          cursor += 1;
        }
      }
      // Skip item ending at `;` or matching `{ ... }`
      let braceDepth = 0;
      let enteredBrace = false;
      while (cursor < tokens.length) {
        const val = tokens[cursor].value;
        if (!enteredBrace && val === ";") {
          cursor += 1;
          break;
        }
        if (val === "{") {
          enteredBrace = true;
          braceDepth += 1;
        } else if (val === "}" && enteredBrace) {
          braceDepth -= 1;
          if (braceDepth === 0) {
            cursor += 1;
            break;
          }
        }
        cursor += 1;
      }
      i = cursor;
      continue;
    }

    out.push(tokens[i]);
    i += 1;
  }

  return out;
}

function expandRustUseTree(tree) {
  const cleaned = tree.replace(/\s+/g, " ").replace(/\s*::\s*/g, "::").trim();
  if (!cleaned) return [];

  function splitTopLevelCommas(str) {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < str.length; i += 1) {
      if (str[i] === "{") depth += 1;
      else if (str[i] === "}") depth = Math.max(0, depth - 1);
      else if (str[i] === "," && depth === 0) {
        parts.push(str.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(str.slice(start).trim());
    return parts.filter(Boolean);
  }

  function expand(node) {
    const braceStart = node.indexOf("{");
    if (braceStart === -1) {
      const noAlias = node.split(/\s+as\s+/)[0].trim();
      return noAlias ? [noAlias] : [];
    }

    let depth = 0;
    let braceEnd = -1;
    for (let i = braceStart; i < node.length; i += 1) {
      if (node[i] === "{") depth += 1;
      else if (node[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          braceEnd = i;
          break;
        }
      }
    }
    if (braceEnd === -1) return [node];

    const prefix = node.slice(0, braceStart).replace(/::\s*$/, "").trim();
    const inner = node.slice(braceStart + 1, braceEnd);
    const items = splitTopLevelCommas(inner);
    const expanded = [];

    for (const item of items) {
      for (const sub of expand(item)) {
        if (sub === "self") {
          if (prefix) expanded.push(prefix);
        } else if (prefix) {
          expanded.push(`${prefix}::${sub}`);
        } else {
          expanded.push(sub);
        }
      }
    }
    return expanded;
  }

  return expand(cleaned);
}

const RUST_PLATFORM_CFG_NAMES = new Set([
  "unix",
  "windows",
  "macos",
  "linux",
  "ios",
  "android",
  "freebsd",
  "netbsd",
  "openbsd",
  "dragonfly",
  "solaris",
  "illumos",
  "emscripten",
  "redox",
  "fuchsia",
  "vxworks",
  "wasm",
]);

function isRustPlatformCfgKey(ident) {
  return ident.startsWith("target_") || RUST_PLATFORM_CFG_NAMES.has(ident);
}

function makeForbiddenRustLayerRule(forbiddenLayers, scopeDesc) {
  const layerGroup = forbiddenLayers.join("|");
  const useLayerRegex = new RegExp(`^(::)?(crate::|super::|self::)*(${layerGroup})(::|$)`);
  const modLayerSet = new Set(forbiddenLayers);
  const inlineLayerRegex = new RegExp(
    `^(::)?((?:crate::|self::|(?:super::)+)(${layerGroup})(::|$)|(${layerGroup})::)`,
  );

  return {
    id:
      forbiddenLayers.includes("adapters") || forbiddenLayers.includes("entrypoints")
        ? "BACKEND_FORBIDDEN_LAYER_DEPENDENCY"
        : "BACKEND_DOMAIN_FORBIDDEN_LAYER",
    label: forbiddenLayers.map((l) => `crate::${l}`).join(" / "),
    matchUsePath: (p) => useLayerRegex.test(p),
    matchModName: (m) => modLayerSet.has(m),
    matchInlinePath: (p) => inlineLayerRegex.test(p),
    reason: `${scopeDesc} must not depend on [${forbiddenLayers.join(", ")}].`,
    remediation: `Respect the 5-layer backend dependency direction; keep ${scopeDesc} decoupled from [${forbiddenLayers.join(", ")}].`,
  };
}

const BACKEND_CORE_PLATFORM_RULES = [
  {
    id: "BACKEND_FORBIDDEN_TAURI",
    label: "tauri:: / tauri_plugin_*",
    matchUsePath: (p) =>
      p === "tauri" ||
      p.startsWith("tauri::") ||
      p === "::tauri" ||
      p.startsWith("::tauri::") ||
      /^(::)?tauri_plugin_[A-Za-z0-9_]+(::|$)/.test(p),
    matchInlinePath: (p) =>
      /^(::)?tauri::/.test(p) || /^(::)?tauri_plugin_[A-Za-z0-9_]+(::|$)/.test(p),
    reason:
      "Backend core layers (domain/providers/application) must not depend on Tauri runtime or plugins.",
    remediation:
      "Keep Tauri types/plugins inside adapters/ and entrypoints/, exposed via providers/ traits.",
  },
  {
    id: "BACKEND_FORBIDDEN_OS_SDK",
    label: "core_graphics / core_foundation / windows::",
    matchUsePath: (p) => /^(::)?(core_graphics|core_foundation|windows)(::|$)/.test(p),
    matchInlinePath: (p) =>
      /^(::)?(core_graphics|core_foundation)(::|$)/.test(p) || /^(::)?windows::/.test(p),
    reason:
      "Backend core layers must remain OS-SDK agnostic (no core_graphics/core_foundation/windows).",
    remediation: "Move platform-specific OS bindings into adapters/ behind a providers/ trait.",
  },
  {
    id: "BACKEND_FORBIDDEN_STD_FS",
    label: "std::fs",
    matchUsePath: (p) => /^(::)?std::fs(::|$)/.test(p),
    matchInlinePath: (p) => /^(::)?std::fs(::|$)/.test(p),
    reason: "Backend core layers must not perform direct filesystem I/O via std::fs.",
    remediation: "Abstract persistence behind a providers/ trait implemented in adapters/.",
  },
];

const BACKEND_RULES_BY_LAYER = {
  domain: [
    ...BACKEND_CORE_PLATFORM_RULES,
    {
      id: "BACKEND_FORBIDDEN_ADAPTERS_OR_ENTRYPOINTS",
      label: "crate::adapters / crate::entrypoints / crate::composition",
      matchUsePath: (p) =>
        /^(::)?(crate::|super::|self::)*(adapters|entrypoints|composition)(::|$)/.test(p),
      matchModName: (m) => m === "adapters" || m === "entrypoints" || m === "composition",
      matchInlinePath: (p) =>
        /^(::)?((?:crate::|self::|(?:super::)+)(adapters|entrypoints|composition)(::|$)|(adapters|entrypoints|composition)::)/.test(
          p,
        ),
      reason: "Domain layer must never depend on adapters, entrypoints, or composition.",
      remediation: "Keep domain/ completely pure and self-contained.",
    },
    makeForbiddenRustLayerRule(["providers", "application"], "Domain layer"),
  ],
  providers: [
    ...BACKEND_CORE_PLATFORM_RULES,
    makeForbiddenRustLayerRule(
      ["application", "adapters", "composition", "entrypoints"],
      "Providers layer",
    ),
  ],
  application: [
    ...BACKEND_CORE_PLATFORM_RULES,
    {
      id: "BACKEND_FORBIDDEN_ADAPTERS_OR_ENTRYPOINTS",
      label: "crate::adapters / crate::entrypoints / crate::composition",
      matchUsePath: (p) =>
        /^(::)?(crate::|super::|self::)*(adapters|entrypoints|composition)(::|$)/.test(p),
      matchModName: (m) => m === "adapters" || m === "entrypoints" || m === "composition",
      matchInlinePath: (p) =>
        /^(::)?((?:crate::|self::|(?:super::)+)(adapters|entrypoints|composition)(::|$)|(adapters|entrypoints|composition)::)/.test(
          p,
        ),
      reason:
        "Application layer must never depend on adapters, entrypoints, or composition.",
      remediation:
        "Depend only on domain/ and providers/ contracts; inject adapters from composition.rs.",
    },
  ],
  adapters: [
    makeForbiddenRustLayerRule(
      ["application", "composition", "entrypoints"],
      "Adapters layer",
    ),
  ],
  entrypoints: [makeForbiddenRustLayerRule(["adapters"], "Entrypoints layer")],
  composition: [],
};

const CORE_PLATFORM_LAYERS = new Set(["domain", "providers", "application"]);

function inspectRustFile(source, layer, relPath) {
  const rules = BACKEND_RULES_BY_LAYER[layer] ?? [];
  const checkPlatformCfg = CORE_PLATFORM_LAYERS.has(layer);
  if (rules.length === 0 && !checkPlatformCfg) return [];

  const rawTokens = tokenizeRust(source);
  const tokens = stripCfgTestTokens(rawTokens);

  const violations = [];
  const seen = new Set();

  function addViolation(rule, line, target) {
    const key = `${line}|${rule.id}|${target}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({
      scope: "backend",
      ruleId: rule.id,
      file: `${relPath}:${line}`,
      target,
      reason: rule.reason,
      remediation: rule.remediation,
    });
  }

  function scanBalancedCfgArgs(openIdx, openChar, closeChar, attrLine, prefixLabel) {
    let depth = 1;
    let cursor = openIdx + 1;
    const hitKeys = [];
    while (cursor < tokens.length && depth > 0) {
      const t = tokens[cursor];
      if (t.value === openChar) depth += 1;
      else if (t.value === closeChar) depth -= 1;
      else if (t.type === "ident" && isRustPlatformCfgKey(t.value)) {
        hitKeys.push(t.value);
      }
      cursor += 1;
    }
    if (hitKeys.length > 0 && checkPlatformCfg) {
      addViolation(
        {
          id: "BACKEND_FORBIDDEN_OS_CFG",
          reason:
            "Backend core layers (domain/providers/application) must contain zero OS/platform conditional compilation or runtime OS branching.",
          remediation:
            "Move OS/platform-specific #[cfg(...)] / #![cfg(...)] / cfg!(...) branches into adapters/ and composition.rs.",
        },
        attrLine,
        `${prefixLabel}(${hitKeys.join(", ")})`,
      );
    }
    return cursor;
  }

  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];

    // 1. Check #[cfg(...)] / #![cfg(...)] / #[cfg_attr(...)] / #![cfg_attr(...)]
    if (tok.value === "#") {
      const isInner = tokens[i + 1]?.value === "!";
      const bracketIdx = isInner ? i + 2 : i + 1;
      const cfgTok = tokens[bracketIdx + 1];
      const openTok = tokens[bracketIdx + 2];
      if (
        tokens[bracketIdx]?.value === "[" &&
        cfgTok?.type === "ident" &&
        !cfgTok.isRaw &&
        (cfgTok.value === "cfg" || cfgTok.value === "cfg_attr") &&
        openTok?.value === "("
      ) {
        const prefix = isInner ? `#![${cfgTok.value}` : `#[${cfgTok.value}`;
        scanBalancedCfgArgs(bracketIdx + 2, "(", ")", tok.line, prefix);
      }
      i += 1;
      continue;
    }

    // 2. Check `cfg!(...)` / `cfg![...]` / `cfg!{...}`
    if (
      tok.type === "ident" &&
      !tok.isRaw &&
      tok.value === "cfg" &&
      tokens[i + 1]?.value === "!"
    ) {
      const delim = tokens[i + 2]?.value;
      const closeMap = { "(": ")", "[": "]", "{": "}" };
      if (delim && closeMap[delim]) {
        i = scanBalancedCfgArgs(i + 2, delim, closeMap[delim], tok.line, "cfg!");
        continue;
      }
    }

    // 3. Check `use ...;` statements (exact `use` keyword line, handles multiple `use` per line)
    if (tok.type === "ident" && !tok.isRaw && tok.value === "use") {
      const prev = tokens[i - 1];
      if (!prev || (prev.value !== "::" && prev.value !== ".")) {
        const useLine = tok.line;
        const treeTokens = [];
        let cursor = i + 1;
        while (cursor < tokens.length && tokens[cursor].value !== ";") {
          treeTokens.push(tokens[cursor]);
          cursor += 1;
        }
        const treeStr = treeTokens
          .map((t) => (t.type === "ident" && t.value === "as" ? " as " : t.value))
          .join("");
        const paths = expandRustUseTree(treeStr);
        for (const p of paths) {
          for (const rule of rules) {
            if (rule.matchUsePath(p)) {
              addViolation(rule, useLine, `use ${p}`);
            }
          }
        }
        i = cursor + 1;
        continue;
      }
    }

    // 4. Check `mod <ident>;` / `mod <ident> {`
    if (
      tok.type === "ident" &&
      !tok.isRaw &&
      tok.value === "mod" &&
      tokens[i + 1]?.type === "ident" &&
      (tokens[i + 2]?.value === ";" || tokens[i + 2]?.value === "{")
    ) {
      const modName = tokens[i + 1].value;
      for (const rule of rules) {
        if (rule.matchModName && rule.matchModName(modName)) {
          addViolation(rule, tok.line, `mod ${modName}`);
        }
      }
      i += 2;
      continue;
    }

    // 5. Check `extern crate <ident>;`
    if (
      tok.type === "ident" &&
      !tok.isRaw &&
      tok.value === "extern" &&
      tokens[i + 1]?.type === "ident" &&
      tokens[i + 1].value === "crate" &&
      tokens[i + 2]?.type === "ident"
    ) {
      const crateName = tokens[i + 2].value;
      for (const rule of rules) {
        if (rule.matchUsePath(crateName)) {
          addViolation(rule, tok.line, `extern crate ${crateName}`);
        }
      }
      i += 3;
      continue;
    }

    // 6. Check inline / statement-level qualified path sequences (`::` + `ident` chains)
    if (
      (tok.value === "::" && tokens[i + 1]?.type === "ident") ||
      (tok.type === "ident" && tokens[i - 1]?.value !== "::")
    ) {
      let pathStr = "";
      let cursor = i;
      if (tokens[cursor].value === "::") {
        pathStr += "::";
        cursor += 1;
      }
      if (tokens[cursor]?.type === "ident") {
        pathStr += tokens[cursor].value;
        cursor += 1;
        while (tokens[cursor]?.value === "::") {
          pathStr += "::";
          cursor += 1;
          if (tokens[cursor]?.type === "ident") {
            pathStr += tokens[cursor].value;
            cursor += 1;
          } else {
            break;
          }
        }
      }
      for (const rule of rules) {
        if (rule.matchInlinePath && rule.matchInlinePath(pathStr)) {
          addViolation(rule, tok.line, pathStr);
        }
      }
      i = cursor;
      continue;
    }

    i += 1;
  }

  return violations;
}

/**
 * Check Rust backend 5-layer architecture boundaries across domain/, providers/,
 * application/, adapters/, entrypoints/, and composition.
 */
export function checkBackendArchitecture(tauriSrcRoot, options = {}) {
  const strict = options.strict ?? true;
  const resolvedRoot = path.resolve(tauriSrcRoot);
  const violations = [];
  const layerCounts = {
    domain: 0,
    providers: 0,
    application: 0,
    adapters: 0,
    entrypoints: 0,
    composition: 0,
  };

  if (!isDirectory(resolvedRoot)) {
    violations.push({
      scope: "backend",
      ruleId: "BACKEND_MISSING_ROOT",
      file: toPosix(resolvedRoot),
      target: resolvedRoot,
      reason: "Backend src-tauri/src directory does not exist.",
      remediation:
        "Provide a valid app/src-tauri/src directory containing domain/, providers/, and application/.",
    });
    return {
      ok: false,
      scope: "backend",
      root: resolvedRoot,
      scannedFiles: 0,
      layerCounts,
      violations,
    };
  }

  let totalScanned = 0;

  for (const layer of BACKEND_REQUIRED_LAYERS) {
    const layerDir = path.join(resolvedRoot, layer);
    if (!isDirectory(layerDir)) {
      if (strict) {
        violations.push({
          scope: "backend",
          ruleId: "BACKEND_MISSING_LAYER",
          file: layer,
          target: toPosix(layerDir),
          reason: `Required backend architecture directory '${layer}/' is missing under ${toPosix(resolvedRoot)}.`,
          remediation: `Create ${layer}/ with Rust modules according to the backend layer architecture.`,
        });
      }
      continue;
    }

    const rsFiles = collectFiles(layerDir, (_, name) => name.endsWith(".rs"));
    layerCounts[layer] = rsFiles.length;
    totalScanned += rsFiles.length;

    if (rsFiles.length === 0) {
      if (strict) {
        violations.push({
          scope: "backend",
          ruleId: "BACKEND_ZERO_FILES",
          file: layer,
          target: "0 .rs files",
          reason: `Backend layer directory '${layer}/' contains 0 .rs files (anti-false-green guard).`,
          remediation: `Add Rust source files to '${layer}/' or verify scan path.`,
        });
      }
      continue;
    }

    for (const filePath of rsFiles) {
      const relPath = toPosix(path.relative(resolvedRoot, filePath));
      const source = fs.readFileSync(filePath, "utf8");
      violations.push(...inspectRustFile(source, layer, relPath));
    }
  }

  for (const layer of ["adapters", "entrypoints"]) {
    const layerDir = path.join(resolvedRoot, layer);
    if (!isDirectory(layerDir)) continue;
    const rsFiles = collectFiles(layerDir, (_, name) => name.endsWith(".rs"));
    layerCounts[layer] = rsFiles.length;
    totalScanned += rsFiles.length;
    if (rsFiles.length === 0 && strict) {
      violations.push({
        scope: "backend",
        ruleId: "BACKEND_ZERO_FILES",
        file: layer,
        target: "0 .rs files",
        reason: `Backend layer directory '${layer}/' exists but contains 0 .rs files.`,
        remediation: `Add Rust source files to '${layer}/' or remove empty directory.`,
      });
      continue;
    }
    for (const filePath of rsFiles) {
      const relPath = toPosix(path.relative(resolvedRoot, filePath));
      const source = fs.readFileSync(filePath, "utf8");
      violations.push(...inspectRustFile(source, layer, relPath));
    }
  }

  const compositionFile = path.join(resolvedRoot, "composition.rs");
  const compositionDir = path.join(resolvedRoot, "composition");
  if (isFile(compositionFile)) {
    layerCounts.composition += 1;
    totalScanned += 1;
    const source = fs.readFileSync(compositionFile, "utf8");
    violations.push(...inspectRustFile(source, "composition", "composition.rs"));
  } else if (isDirectory(compositionDir)) {
    const rsFiles = collectFiles(compositionDir, (_, name) => name.endsWith(".rs"));
    layerCounts.composition += rsFiles.length;
    totalScanned += rsFiles.length;
    for (const filePath of rsFiles) {
      const relPath = toPosix(path.relative(resolvedRoot, filePath));
      const source = fs.readFileSync(filePath, "utf8");
      violations.push(...inspectRustFile(source, "composition", relPath));
    }
  }

  if (totalScanned === 0 && strict && violations.length === 0) {
    violations.push({
      scope: "backend",
      ruleId: "BACKEND_ZERO_FILES",
      file: toPosix(resolvedRoot),
      target: "0 .rs files",
      reason: "Backend architecture scan covered 0 Rust source files.",
      remediation: "Ensure domain/, providers/, and application/ contain .rs source files.",
    });
  }

  return {
    ok: violations.length === 0,
    scope: "backend",
    root: resolvedRoot,
    scannedFiles: totalScanned,
    layerCounts,
    violations,
  };
}

/**
 * Run both client and backend architecture checks.
 */
export function runArchitectureCheck(options = {}) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const appRoot = path.resolve(scriptDir, "..");
  const clientRoot = options.clientRoot ?? path.join(appRoot, "src");
  const backendRoot = options.backendRoot ?? path.join(appRoot, "src-tauri", "src");
  const strict = options.strict ?? true;

  const client = checkClientArchitecture(clientRoot);
  const backend = checkBackendArchitecture(backendRoot, { strict });
  const violations = [...client.violations, ...backend.violations];

  return {
    ok: client.ok && backend.ok,
    client,
    backend,
    violations,
  };
}

function formatViolation(v) {
  return [
    `[${v.ruleId}] (${v.scope}) ${v.file}`,
    `  actual : ${v.target ?? "(none)"}`,
    `  reason : ${v.reason}`,
    `  fix    : ${v.remediation}`,
  ].join("\n");
}

function main() {
  const strict = !process.argv.includes("--non-strict");
  const result = runArchitectureCheck({ strict });

  if (!result.ok) {
    console.error(
      `Architecture check FAILED with ${result.violations.length} violation(s) ` +
        `(scanned client=${result.client.scannedFiles}, backend=${result.backend.scannedFiles}):\n`,
    );
    for (const v of result.violations) {
      console.error(formatViolation(v));
      console.error("");
    }
    process.exitCode = 1;
    return;
  }

  console.log(
    `Architecture check PASSED: client=${result.client.scannedFiles} file(s), ` +
      `backend=${result.backend.scannedFiles} file(s) ` +
      `(domain=${result.backend.layerCounts.domain}, providers=${result.backend.layerCounts.providers}, ` +
      `application=${result.backend.layerCounts.application}, adapters=${result.backend.layerCounts.adapters}, ` +
      `entrypoints=${result.backend.layerCounts.entrypoints}, composition=${result.backend.layerCounts.composition}).`,
  );
}

const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  main();
}
