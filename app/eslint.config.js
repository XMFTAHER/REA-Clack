import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import js from "@eslint/js";
import tseslint from "typescript-eslint";

const APP_ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SRC_ROOT = path.resolve(APP_ROOT, "src");

const TAURI_PATTERN = {
  regex: "^@tauri-apps(/|$)",
  message:
    "Only src/adapters/** and composition entries (src/main.ts, src/settings/main.ts) may import @tauri-apps/*.",
};

const LAYER_PATTERNS = {
  adapters: {
    regex: "(^|/)adapters(/|$)",
    message: "Only src/adapters/** and composition entries may import from adapters.",
  },
  ports: {
    regex: "(^|/)ports(/|$)",
    message: "Layer boundary violation: cannot import from ports.",
  },
  abilities: {
    regex: "(^|/)abilities(/|$)",
    message: "Layer boundary violation: cannot import from abilities.",
  },
  activities: {
    regex: "(^|/)activities(/|$)",
    message: "Layer boundary violation: cannot import from activities.",
  },
  presentation: {
    regex: "(^|/)presentation(/|$)",
    message: "Layer boundary violation: cannot import from presentation.",
  },
  entrypoints: {
    regex: "^(?:\\.{1,2}/|@/|/src/)+(?:main(?:\\.[cm]?[jt]sx?)?|settings(?:/main)?(?:\\.[cm]?[jt]sx?)?)(?:[?#].*)?$",
    message: "Business layers must not reverse-import composition entrypoints.",
  },
};

const ALLOWED_LAYER_TARGETS = {
  types: new Set(["types"]),
  ports: new Set(["types", "ports"]),
  abilities: new Set(["types", "ports", "abilities"]),
  activities: new Set(["types", "ports", "abilities", "activities"]),
  presentation: new Set(["types", "ports", "abilities", "activities", "presentation"]),
  adapters: new Set(["types", "ports", "abilities", "adapters"]),
  entrypoint: null,
  other: null,
};

const CLIENT_LAYER_LIST = [
  "types",
  "ports",
  "abilities",
  "activities",
  "presentation",
  "adapters",
];

const CLIENT_ENTRYPOINTS = new Set(["main.ts", "settings/main.ts", "settings.ts"]);
const ENTRYPOINT_STEMS = new Set(["main", "settings/main", "settings"]);
const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isEntrypointRelPath(relPosix) {
  const cleaned = relPosix.replace(/\/+$/, "");
  const stem = cleaned.replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, "");
  return ENTRYPOINT_STEMS.has(stem);
}

function classifyLayer(relPosix) {
  if (isEntrypointRelPath(relPosix)) return "entrypoint";
  const seg = relPosix.split("/")[0];
  return Object.hasOwn(ALLOWED_LAYER_TARGETS, seg) ? seg : "other";
}

function stripQueryAndHash(specifier) {
  const idx = specifier.search(/[?#]/);
  return idx === -1 ? specifier : specifier.slice(0, idx);
}

function isTauriSpecifier(specifier, stripQuery = true) {
  const clean = stripQuery ? stripQueryAndHash(specifier) : specifier;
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

function resolveGlobBaseDir(fileAbs, baseStr, srcRoot) {
  const cleanBase = stripQueryAndHash(baseStr);
  const projectRoot = getProjectRootForSrc(srcRoot);
  if (
    cleanBase.startsWith("./") ||
    cleanBase.startsWith("../") ||
    cleanBase === "." ||
    cleanBase === ".."
  ) {
    return path.resolve(path.dirname(fileAbs), cleanBase);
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
  return path.resolve(path.dirname(fileAbs), cleanBase);
}

function normalizeGlobPatternFromSrc(fileAbs, rawPattern, srcRoot, baseDirAbs) {
  const isNegated = rawPattern.startsWith("!");
  const body = isNegated ? rawPattern.slice(1) : rawPattern;
  const expandedList = expandGlobBraces(body);
  const projectRoot = getProjectRootForSrc(srcRoot);
  const out = [];

  for (const pat of expandedList) {
    if (isTauriSpecifier(pat, false)) {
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
      anchorAbs = baseDirAbs ?? path.dirname(fileAbs);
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

function collectClientRelPaths(srcRoot) {
  const results = [];
  if (!fs.existsSync(srcRoot)) return results;
  try {
    if (!fs.statSync(srcRoot).isDirectory()) return results;
  } catch {
    return results;
  }
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name === "node_modules" ||
        entry.name === "dist" ||
        entry.name === ".git"
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (
        entry.isFile() &&
        !entry.name.endsWith(".d.ts") &&
        SOURCE_EXTS.has(path.extname(entry.name))
      ) {
        results.push(toPosix(path.relative(srcRoot, full)));
      }
    }
  }
  walk(srcRoot);
  return results;
}

function resolveRelFromSrc(fileAbs, specifier, srcRoot) {
  const clean = stripQueryAndHash(specifier);
  let targetAbs = null;
  if (
    clean.startsWith("./") ||
    clean.startsWith("../") ||
    clean === "." ||
    clean === ".."
  ) {
    targetAbs = path.resolve(path.dirname(fileAbs), clean);
  } else if (clean.startsWith("@/")) {
    targetAbs = path.resolve(srcRoot, clean.slice(2));
  } else if (clean.startsWith("/src/")) {
    targetAbs = path.resolve(srcRoot, clean.slice("/src/".length));
  } else if (clean === "/src") {
    targetAbs = srcRoot;
  } else {
    return null;
  }

  const rel = toPosix(path.relative(srcRoot, targetAbs));
  return rel.startsWith("../") ? null : rel;
}

function inspectGlobOptions(optionsNode) {
  if (!optionsNode) return { status: "none", base: null };
  if (optionsNode.type !== "ObjectExpression") {
    return { status: "unsafe", base: null };
  }
  for (const prop of optionsNode.properties) {
    if (prop.type === "SpreadElement") {
      return { status: "unsafe", base: null };
    }
    const keyName =
      prop.key?.type === "Identifier"
        ? prop.key.name
        : prop.key?.type === "Literal"
          ? String(prop.key.value)
          : null;
    if (keyName === "base") {
      if (prop.shorthand) return { status: "unsafe", base: null };
      if (prop.value?.type === "Literal" && typeof prop.value.value === "string") {
        return { status: "static", base: prop.value.value };
      }
      if (
        prop.value?.type === "TemplateLiteral" &&
        prop.value.expressions.length === 0
      ) {
        const text =
          prop.value.quasis[0]?.value.cooked ?? prop.value.quasis[0]?.value.raw ?? "";
        return { status: "static", base: text };
      }
      return { status: "unsafe", base: null };
    }
  }
  return { status: "none", base: null };
}

function extractExprFragments(node) {
  if (!node) return [];
  if (node.type === "Literal" && typeof node.value === "string") {
    return [node.value];
  }
  if (node.type === "TemplateLiteral") {
    return node.quasis.map((q) => q.value.cooked ?? q.value.raw ?? "");
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    return [...extractExprFragments(node.left), ...extractExprFragments(node.right)];
  }
  return [];
}

function extractLeadingPrefix(node) {
  if (!node) return "";
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral") {
    return node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw ?? "";
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    return extractLeadingPrefix(node.left);
  }
  return "";
}

const archBoundariesPlugin = {
  rules: {
    "layer-boundaries": {
      meta: {
        type: "problem",
        docs: {
          description:
            "Enforce 4-layer boundaries for static/dynamic imports, import.meta.glob, and entrypoint reverse imports.",
        },
        schema: [],
      },
      create(context) {
        const effectiveAppRoot = context.cwd || APP_ROOT;
        const srcRoot = fs.existsSync(path.resolve(effectiveAppRoot, "src"))
          ? path.resolve(effectiveAppRoot, "src")
          : DEFAULT_SRC_ROOT;
        const rawFilename = context.filename ?? "";
        const fileAbs = path.isAbsolute(rawFilename)
          ? rawFilename
          : path.resolve(effectiveAppRoot, rawFilename);
        const relFile = toPosix(path.relative(srcRoot, fileAbs));
        if (relFile.startsWith("../")) {
          return {};
        }

        const sourceLayer = classifyLayer(relFile);

        function checkTargetRel(node, targetRel, kind) {
          const targetLayer = classifyLayer(targetRel);
          if (targetLayer === "entrypoint" && sourceLayer !== "entrypoint") {
            context.report({
              node,
              message: `Layer '${sourceLayer}' (${kind}) must not reverse-import composition entrypoint '${targetRel}'.`,
            });
            return true;
          }

          if (sourceLayer === "other" && targetLayer === "adapters") {
            context.report({
              node,
              message: `Non-adapter module (${kind}) must not import from 'adapters/'.`,
            });
            return true;
          }

          const allowed = ALLOWED_LAYER_TARGETS[sourceLayer];
          if (
            allowed &&
            targetLayer !== "other" &&
            targetLayer !== "entrypoint" &&
            !allowed.has(targetLayer)
          ) {
            context.report({
              node,
              message: `Layer '${sourceLayer}' (${kind}) cannot import from '${targetLayer}' ('${targetRel}').`,
            });
            return true;
          }

          return false;
        }

        function checkSpecifier(node, specifier, kind) {
          if (isTauriSpecifier(specifier)) {
            if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
              context.report({
                node,
                message: `Layer '${sourceLayer}' (${kind}) must not import '@tauri-apps/*'.`,
              });
            }
            return true;
          }

          const targetRel = resolveRelFromSrc(fileAbs, specifier, srcRoot);
          if (targetRel === null) {
            return false;
          }

          return checkTargetRel(node, targetRel, kind);
        }

        function checkDynamicImport(node, expr, kind) {
          if (!expr) return;
          if (expr.type === "Literal" && typeof expr.value === "string") {
            checkSpecifier(node, expr.value, kind);
            return;
          }
          if (expr.type === "TemplateLiteral" && expr.expressions.length === 0) {
            const text = expr.quasis[0]?.value.cooked ?? expr.quasis[0]?.value.raw ?? "";
            checkSpecifier(node, text, kind);
            return;
          }

          const fragments = extractExprFragments(expr);
          const prefix = extractLeadingPrefix(expr);
          if (
            isTauriSpecifier(prefix) ||
            fragments.some((f) => f.includes("@tauri-apps")) ||
            fragments.join("").includes("@tauri-apps")
          ) {
            if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
              context.report({
                node,
                message: `Layer '${sourceLayer}' (${kind}) must not dynamically import '@tauri-apps/*'.`,
              });
            }
            return;
          }

          if (prefix) {
            const rel = resolveRelFromSrc(fileAbs, prefix, srcRoot);
            if (rel !== null && rel !== "") {
              if (checkTargetRel(node, rel, kind)) {
                return;
              }
              const targetLayer = classifyLayer(rel);
              if (targetLayer === sourceLayer && !isEntrypointRelPath(rel)) {
                return;
              }
            }
          }

          if (sourceLayer !== "entrypoint") {
            context.report({
              node,
              message: `Non-literal ${kind} in layer '${sourceLayer}' cannot be statically verified against layer boundaries.`,
            });
          }
        }

        function checkGlobCall(callNode) {
          const globOpts = inspectGlobOptions(callNode.arguments[1]);
          if (globOpts.status === "unsafe") {
            if (sourceLayer !== "entrypoint") {
              context.report({
                node: callNode.arguments[1] ?? callNode,
                message: `import.meta.glob options in layer '${sourceLayer}' contain non-static base or spread options.`,
              });
            }
            return;
          }

          let baseDirAbs = null;
          if (globOpts.status === "static" && globOpts.base !== null) {
            if (isTauriSpecifier(globOpts.base)) {
              if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
                context.report({
                  node: callNode.arguments[1] ?? callNode,
                  message: `Layer '${sourceLayer}' (glob) must not target '@tauri-apps/*' via base option.`,
                });
              }
              return;
            }
            baseDirAbs = resolveGlobBaseDir(fileAbs, globOpts.base, srcRoot);
            const projectRoot = getProjectRootForSrc(srcRoot);
            const baseRel = toPosix(path.relative(projectRoot, baseDirAbs));
            if (baseRel.startsWith("../")) {
              if (sourceLayer !== "entrypoint") {
                context.report({
                  node: callNode.arguments[1] ?? callNode,
                  message: `import.meta.glob 'base' in layer '${sourceLayer}' resolves outside project root.`,
                });
              }
              return;
            }
          }

          const patArg = callNode.arguments[0];
          const patNodes =
            patArg?.type === "ArrayExpression" ? patArg.elements : [patArg];

          const positivePatterns = [];
          const negativePatterns = [];

          for (const itemNode of patNodes) {
            if (!itemNode) continue;
            let rawPattern = null;
            if (itemNode.type === "Literal" && typeof itemNode.value === "string") {
              rawPattern = itemNode.value;
            } else if (
              itemNode.type === "TemplateLiteral" &&
              itemNode.expressions.length === 0
            ) {
              rawPattern =
                itemNode.quasis[0]?.value.cooked ?? itemNode.quasis[0]?.value.raw ?? "";
            }

            if (rawPattern === null) {
              const fragments = extractExprFragments(itemNode);
              const prefix = extractLeadingPrefix(itemNode);
              if (
                isTauriSpecifier(prefix, false) ||
                fragments.some((f) => f.includes("@tauri-apps")) ||
                fragments.join("").includes("@tauri-apps")
              ) {
                if (sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
                  context.report({
                    node: itemNode,
                    message: `Layer '${sourceLayer}' (glob) must not dynamically match '@tauri-apps/*'.`,
                  });
                }
                continue;
              }
              if (sourceLayer !== "entrypoint") {
                context.report({
                  node: itemNode,
                  message: `Non-literal glob pattern in layer '${sourceLayer}' cannot be statically verified.`,
                });
              }
              return;
            }

            const entries = normalizeGlobPatternFromSrc(
              fileAbs,
              rawPattern,
              srcRoot,
              baseDirAbs,
            );
            for (const entry of entries) {
              if (entry.isTauri) {
                if (!entry.isNegated && sourceLayer !== "adapters" && sourceLayer !== "entrypoint") {
                  context.report({
                    node: itemNode,
                    message: `Layer '${sourceLayer}' (glob) must not import '@tauri-apps/*'.`,
                  });
                }
                continue;
              }
              if (entry.outsideSrc) {
                if (!entry.isNegated && sourceLayer !== "entrypoint") {
                  context.report({
                    node: itemNode,
                    message: `Glob pattern '${rawPattern}' outside project root cannot be verified against layer boundaries.`,
                  });
                }
                continue;
              }
              if (entry.nonSrcPath) {
                continue;
              }
              const regex = globToRegExp(entry.normalized);
              if (entry.isNegated) {
                negativePatterns.push(regex);
              } else {
                positivePatterns.push(regex);
              }
            }
          }

          if (positivePatterns.length === 0) return;

          const allRelPaths = collectClientRelPaths(srcRoot);
          const presentLayers = new Set(allRelPaths.map((p) => classifyLayer(p)));
          const candidates = [...allRelPaths];
          for (const layer of CLIENT_LAYER_LIST) {
            if (!presentLayers.has(layer)) {
              candidates.push(`${layer}/__probe__.ts`);
            }
          }
          for (const ep of CLIENT_ENTRYPOINTS) {
            if (!allRelPaths.includes(ep)) {
              candidates.push(ep);
            }
          }

          const reportedLayers = new Set();
          for (const candidate of candidates) {
            if (candidate === relFile) continue;
            if (!positivePatterns.some((re) => re.test(candidate))) continue;
            if (negativePatterns.some((re) => re.test(candidate))) continue;
            const targetLayer = classifyLayer(candidate);
            const dedupKey = targetLayer === "entrypoint" ? candidate : targetLayer;
            if (reportedLayers.has(dedupKey)) continue;
            if (checkTargetRel(callNode, candidate, "glob")) {
              reportedLayers.add(dedupKey);
            }
          }
        }

        return {
          ImportDeclaration(node) {
            if (typeof node.source?.value === "string") {
              checkSpecifier(node.source, node.source.value, "static import");
            }
          },
          ExportNamedDeclaration(node) {
            if (typeof node.source?.value === "string") {
              checkSpecifier(node.source, node.source.value, "re-export");
            }
          },
          ExportAllDeclaration(node) {
            if (typeof node.source?.value === "string") {
              checkSpecifier(node.source, node.source.value, "re-export");
            }
          },
          TSImportEqualsDeclaration(node) {
            const expr = node.moduleReference?.expression;
            if (expr?.type === "Literal" && typeof expr.value === "string") {
              checkSpecifier(expr, expr.value, "import =");
            }
          },
          TSImportType(node) {
            const lit = node.argument?.literal;
            if (lit?.type === "Literal" && typeof lit.value === "string") {
              checkSpecifier(node.argument, lit.value, "type import()");
            }
          },
          ImportExpression(node) {
            checkDynamicImport(node, node.source, "dynamic import()");
          },
          CallExpression(node) {
            if (
              node.callee?.type === "MemberExpression" &&
              node.callee.object?.type === "MetaProperty" &&
              node.callee.object.meta?.name === "import" &&
              node.callee.object.property?.name === "meta" &&
              node.callee.property?.name === "glob"
            ) {
              checkGlobCall(node);
            }
          },
        };
      },
    },
  },
};

export default tseslint.config(
  { ignores: ["dist/", "src-tauri/target/", "tools/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      "@typescript-eslint/no-non-null-assertion": "off",
    },
  },
  {
    files: ["src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"],
    plugins: {
      arch: archBoundariesPlugin,
    },
    rules: {
      "arch/layer-boundaries": "error",
    },
  },
  {
    files: ["src/**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}"],
    ignores: ["src/adapters/**", "src/main.ts", "src/settings/main.ts", "src/settings.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [TAURI_PATTERN, LAYER_PATTERNS.adapters, LAYER_PATTERNS.entrypoints],
        },
      ],
    },
  },
  {
    files: ["src/types/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            TAURI_PATTERN,
            LAYER_PATTERNS.adapters,
            LAYER_PATTERNS.ports,
            LAYER_PATTERNS.abilities,
            LAYER_PATTERNS.activities,
            LAYER_PATTERNS.presentation,
            LAYER_PATTERNS.entrypoints,
          ],
        },
      ],
    },
  },
  {
    files: ["src/ports/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            TAURI_PATTERN,
            LAYER_PATTERNS.adapters,
            LAYER_PATTERNS.abilities,
            LAYER_PATTERNS.activities,
            LAYER_PATTERNS.presentation,
            LAYER_PATTERNS.entrypoints,
          ],
        },
      ],
    },
  },
  {
    files: ["src/abilities/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            TAURI_PATTERN,
            LAYER_PATTERNS.adapters,
            LAYER_PATTERNS.activities,
            LAYER_PATTERNS.presentation,
            LAYER_PATTERNS.entrypoints,
          ],
        },
      ],
    },
  },
  {
    files: ["src/activities/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            TAURI_PATTERN,
            LAYER_PATTERNS.adapters,
            LAYER_PATTERNS.presentation,
            LAYER_PATTERNS.entrypoints,
          ],
        },
      ],
    },
  },
  {
    files: ["src/presentation/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [TAURI_PATTERN, LAYER_PATTERNS.adapters, LAYER_PATTERNS.entrypoints],
        },
      ],
    },
  },
  {
    files: ["src/adapters/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            LAYER_PATTERNS.activities,
            LAYER_PATTERNS.presentation,
            LAYER_PATTERNS.entrypoints,
          ],
        },
      ],
    },
  },
);
