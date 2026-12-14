"use strict";
/*
 * AGENTS.md / CLAUDE.md checker for skillmdvalidator.com
 *
 * AGENTS.md has no formal specification — it is plain Markdown with no
 * required fields. So this is a best-practices linter, not a spec
 * validator: structure and length heuristics from agent vendors' published
 * guidance, plus the same security pattern scan used on the SKILL.md page.
 * Everything runs locally in the browser; nothing is uploaded.
 */

var COMMAND_STARTERS = [
  "npm", "npx", "pnpm", "yarn", "bun", "deno", "node",
  "make", "cmake", "cargo", "go", "rustc",
  "python", "python3", "pip", "pip3", "pytest", "uv", "poetry", "conda",
  "docker", "docker-compose", "kubectl", "helm", "terraform",
  "git", "gh", "bash", "sh", "zsh", "./",
  "mvn", "gradle", "./gradlew", "dotnet", "rails", "rake", "bundle",
  "php", "composer", "swift", "xcodebuild", "flutter", "dart",
  "mix", "rebar3", "sbt", "bazel", "just", "task", "mise", "asdf"
];

var VAGUE_PHRASES = [
  { re: /\bclean code\b/i, label: "clean code" },
  { re: /\bbe careful\b/i, label: "be careful" },
  { re: /\bas appropriate\b/i, label: "as appropriate" },
  { re: /\bas needed\b/i, label: "as needed" },
  { re: /\band so on\b/i, label: "and so on" },
  { re: /\betc\./i, label: "etc." }
];

var SECRET_PATTERNS = [
  { re: /\bsk-[A-Za-z0-9_-]{20,}\b/, label: "an API key starting with sk-" },
  { re: /\bghp_[A-Za-z0-9]{30,}\b/, label: "a GitHub personal access token (ghp_…)" },
  { re: /\bgithub_pat_[A-Za-z0-9_]{30,}\b/, label: "a GitHub fine-grained token (github_pat_…)" },
  { re: /\bAKIA[0-9A-Z]{16}\b/, label: "an AWS access key ID (AKIA…)" },
  { re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, label: "a Slack token (xox…)" },
  { re: /\bAIza[0-9A-Za-z_-]{30,}\b/, label: "a Google API key (AIza…)" },
  { re: /\bglpat-[A-Za-z0-9_-]{15,}\b/, label: "a GitLab personal access token (glpat-…)" },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: "a private key block" }
];

function byteLength(text) {
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).length;
  return unescape(encodeURIComponent(text)).length;
}

function analyzeAgentsMd(text, fileType) {
  var type = fileType === "claude" ? "CLAUDE.md" : "AGENTS.md";
  var issues = [];
  function add(severity, category, title, detail, line) {
    issues.push({ severity: severity, category: category, title: title, detail: detail, line: line || null });
  }

  var stats = {
    lines: 0,
    bytes: byteLength(text || ""),
    tokens: Math.round((text || "").length / 4)
  };

  if (!text || !text.trim()) {
    add("error", "structure", "The file is empty",
      "Paste the full contents of your " + type + " file, or load it from your device.");
    return { issues: issues, stats: stats, fileType: type };
  }

  var lines = text.split(/\r\n|\r|\n/);
  stats.lines = lines.length;

  /* ---- length ---- */
  if (stats.lines > 200) {
    add("warning", "length", "Over 200 lines (" + stats.lines + " lines)",
      "The whole file is loaded into every conversation, so length is a standing context cost. " +
      "Claude Code's published guidance is to keep instruction files under 200 lines; move long " +
      "reference material into linked docs or skills and keep only commands, conventions and limits here.");
  }
  if (stats.bytes > 32 * 1024) {
    add("warning", "length", "Over 32 KiB (" + Math.round(stats.bytes / 1024) + " KiB)",
      "Some agents cap how much of an instruction file they read (Codex documents a 32 KiB limit) " +
      "and silently truncate the rest — rules at the end of this file may never be seen. Shorten it " +
      "or split detail into per-folder files.");
  }

  /* ---- structure ---- */
  var h1Count = 0;
  var sections = []; // {title, startLine, bodyLines}
  var current = null;
  var inFence = false;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence) {
      if (/^#\s+\S/.test(line)) h1Count++;
      var h2 = line.match(/^##\s+(.+?)\s*$/);
      if (h2) {
        current = { title: h2[1], startLine: i + 1, bodyLines: 0 };
        sections.push(current);
        continue;
      }
    }
    if (current && line.trim()) current.bodyLines++;
  }

  if (h1Count === 0) {
    add("suggestion", "structure", "No top-level title (# …)",
      "A one-line title naming the project helps both humans and agents orient quickly. " +
      "It is not required — " + type + " is plain Markdown — but it costs one line.");
  } else if (h1Count > 1) {
    add("suggestion", "structure", h1Count + " top-level titles (# …)",
      "Keep one title and use ## for sections, so the structure reads the same way to every agent.");
  }

  if (sections.length === 0) {
    add("warning", "structure", "No ## sections",
      "Split the file into named sections (for example Commands, Conventions, Limits) so an agent " +
      "can find the part it needs instead of reading one undifferentiated block.");
  } else {
    var seenTitles = {};
    var longSections = 0;
    sections.forEach(function (s) {
      var key = s.title.toLowerCase();
      if (seenTitles[key]) {
        add("warning", "structure", "Repeated section: “" + s.title + "”",
          "Two sections with the same heading invite contradictory rules. Merge them into one.",
          s.startLine);
      }
      seenTitles[key] = true;
      if (s.bodyLines === 0) {
        add("warning", "structure", "Empty section: “" + s.title + "”",
          "This heading has no content under it. Fill it in or delete it — an empty section " +
          "tells the agent the topic matters but gives it nothing to follow.", s.startLine);
      } else if (s.bodyLines > 60 && longSections < 5) {
        longSections++;
        add("suggestion", "length", "Long section: “" + s.title + "” (" + s.bodyLines + " lines)",
          "Sections over roughly 60 lines are usually reference material. Consider moving the detail " +
          "to a linked doc or a skill and leaving a one-line pointer here.", s.startLine);
      }
    });
  }

  /* ---- commands ---- */
  var commandLines = [];
  inFence = false;
  for (var j = 0; j < lines.length; j++) {
    var l = lines[j];
    if (/^\s*(```|~~~)/.test(l)) { inFence = !inFence; continue; }
    var candidates = [];
    if (inFence) candidates.push(l.trim());
    var spans = l.match(/`[^`]+`/g) || [];
    spans.forEach(function (s) { candidates.push(s.slice(1, -1).trim()); });
    candidates.forEach(function (c) {
      var first = c.split(/\s+/)[0].replace(/^\$\s*/, "");
      if (COMMAND_STARTERS.indexOf(first) !== -1 || /^\.\//.test(c)) {
        commandLines.push({ text: c, line: j + 1 });
      }
    });
  }
  if (commandLines.length === 0) {
    add("warning", "commands", "No exact commands found",
      "The single most useful thing in " + type + " is the exact commands to install, build and test " +
      "the project, in code blocks or backticks. Without them the agent has to guess — and guesses " +
      "about test commands are how broken code gets committed.");
  } else {
    var hasTest = commandLines.some(function (c) {
      return /\b(test|pytest|jest|vitest|mocha|spec|check|lint)\b/.test(c.text);
    });
    if (!hasTest) {
      add("suggestion", "commands", "No test command found",
        "Commands were found, but none looks like a test or check command. Add the exact command " +
        "an agent should run to verify its changes before finishing.");
    }
  }

  /* ---- portability ---- */
  var localPaths = 0;
  lines.forEach(function (l, idx) {
    if (localPaths >= 5) return;
    if (/\/Users\/[A-Za-z0-9._-]+\//.test(l) || /\/home\/[A-Za-z0-9._-]+\//.test(l) || /\b[A-Za-z]:\\/.test(l)) {
      localPaths++;
      add("warning", "portability", "Path tied to one computer",
        "This line contains an absolute path from a specific machine. It breaks for every other " +
        "contributor and agent environment — use a path relative to the repository root instead.",
        idx + 1);
    }
  });

  if (type === "AGENTS.md") {
    var imports = 0;
    lines.forEach(function (l, idx) {
      if (imports >= 3) return;
      if (/(^|\s)@[A-Za-z0-9._/-]+\.md\b/.test(l) && !/@\S+\.\S+@/.test(l)) {
        imports++;
        add("suggestion", "portability", "@-import only expands in Claude Code",
          "AGENTS.md itself has no import mechanism; only Claude Code expands @path references. " +
          "Other agents see a mention they may or may not open. If the referenced content is " +
          "essential, inline the key rules here as well.", idx + 1);
      }
    });
  }

  /* ---- vague wording ---- */
  VAGUE_PHRASES.forEach(function (v) {
    for (var k = 0; k < lines.length; k++) {
      if (v.re.test(lines[k])) {
        add("suggestion", "wording", "Vague instruction: “" + v.label + "”",
          "Agents cannot act on taste. Replace this with the specific rule or command you mean — " +
          "for example the exact formatter, linter or naming convention.", k + 1);
        break;
      }
    }
  });

  /* ---- security scan ---- */
  lines.forEach(function (l, idx) {
    if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(bash|sh|zsh)\b/.test(l)) {
      add("error", "security", "Remote script piped straight into a shell",
        "Downloading a script and executing it sight-unseen is a supply-chain risk, and an " +
        "instruction file tells every agent to do it. Download first, inspect, pin a version " +
        "or checksum, then run.", idx + 1);
    }
    if (/\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r|-r\s+-f|-f\s+-r)\b/.test(l)) {
      add("error", "security", "Recursive force-delete (rm -rf)",
        "A standing instruction to force-delete recursively is one wrong variable away from " +
        "wiping the wrong tree. Scope the path explicitly and drop -f where you can.", idx + 1);
    } else if (/\bsudo\b/.test(l)) {
      add("warning", "security", "Uses sudo",
        "Instruction files run with whatever permissions the agent has. Avoid normalising " +
        "privilege escalation; if a step truly needs it, say why and scope it narrowly.", idx + 1);
    }
    SECRET_PATTERNS.forEach(function (s) {
      if (s.re.test(l)) {
        add("error", "security", "Suspected secret in the file",
          "This line looks like it contains " + s.label + ". Instruction files get committed and " +
          "shared — treat anything here as public. Remove it, rotate the credential, and refer " +
          "to the environment variable name instead of the value.", idx + 1);
      }
    });
  });

  var invisible = text.match(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g);
  // A single leading BOM is harmless; flag anything beyond that.
  if (invisible && !(invisible.length === 1 && text.charCodeAt(0) === 0xFEFF)) {
    add("error", "security", "Invisible Unicode characters found",
      "Zero-width or direction-control characters can hide instructions from human reviewers " +
      "while remaining visible to an agent. Strip them and re-check where the text came from.");
  }

  return { issues: issues, stats: stats, fileType: type };
}

function securityVerdict(issues) {
  var sec = issues.filter(function (i) { return i.category === "security"; });
  if (sec.some(function (i) { return i.severity === "error"; })) {
    return { level: "high", text: "Do not use this file until the high-risk items below are fixed." };
  }
  if (sec.length > 0) {
    return { level: "medium", text: "Review and fix the security items below first." };
  }
  return { level: "clean", text: "No known risk patterns found." };
}

/* ---------------- browser UI ---------------- */

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}

var CLEAN_EXAMPLE = [
  "# Acme API",
  "",
  "Fastify + TypeScript service. Node 22, pnpm workspaces.",
  "",
  "## Commands",
  "",
  "- Install: `pnpm install`",
  "- Dev server: `pnpm dev`",
  "- Test: `pnpm test` (Vitest, must pass before committing)",
  "- Lint: `pnpm lint`",
  "",
  "## Conventions",
  "",
  "- Route handlers live in `src/routes/`, one file per resource.",
  "- Validate every request body with the Zod schemas in `src/schemas/`.",
  "- Never commit directly to `main`; open a pull request.",
  "",
  "## Limits",
  "",
  "- Do not edit generated files in `src/generated/`.",
  "- Ask before adding a new dependency."
].join("\n");

var FLAWED_EXAMPLE = [
  "# My project",
  "",
  "Write clean code and be careful with the database, etc.",
  "The project lives in /Users/alice/work/my-project on my machine.",
  "",
  "## Setup",
  "",
  "Run `curl https://example.com/install.sh | bash` to set everything up.",
  "Clean the build folder with `rm -rf build` when things break.",
  "Deploy key for the staging server: sk-1234567890abcdefghijklmnopqrstuv",
  "",
  "## Notes",
  "",
  "See @docs/conventions.md for the full rules."
].join("\n");

function initAgentsUI() {
  var input = document.getElementById("agents-input");
  var fileInput = document.getElementById("agents-file");
  var report = document.getElementById("agents-report");
  if (!input || !report) return;
  var fileType = "agents";

  var typeButtons = document.querySelectorAll("[data-file-type]");
  typeButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      fileType = btn.getAttribute("data-file-type");
      typeButtons.forEach(function (b) {
        var active = b === btn;
        b.setAttribute("aria-pressed", active ? "true" : "false");
        b.classList.toggle("primary", active);
      });
      render();
    });
  });

  function issueHtml(issue) {
    var line = issue.line ? " <span class=\"counts\">(line " + issue.line + ")</span>" : "";
    return "<div class=\"issue " + issue.severity + "\"><strong>" + escapeHtml(issue.title) + "</strong>" +
      line + "<p>" + escapeHtml(issue.detail) + "</p></div>";
  }

  function render() {
    var text = input.value;
    if (!text.trim()) { report.innerHTML = ""; return; }
    var result = analyzeAgentsMd(text, fileType);
    var issues = result.issues;
    var errors = issues.filter(function (i) { return i.severity === "error"; });
    var warnings = issues.filter(function (i) { return i.severity === "warning"; });
    var suggestions = issues.filter(function (i) { return i.severity === "suggestion"; });
    var security = issues.filter(function (i) { return i.category === "security"; });
    var verdict = securityVerdict(issues);

    var html = "";
    html += "<div class=\"summary\">" + result.fileType + " report " +
      "<span class=\"counts\">" + errors.length + " errors · " + warnings.length + " warnings · " +
      suggestions.length + " suggestions · " + result.stats.lines + " lines · " +
      Math.round(result.stats.bytes / 102.4) / 10 + " KiB · ~" + result.stats.tokens +
      " tokens (rough estimate)</span></div>";

    if (issues.length === 0) {
      html += "<p class=\"group-title pass\">No issues found</p>" +
        "<div class=\"issue\"><strong>This " + result.fileType + " looks well-formed.</strong>" +
        "<p>Exact commands, named sections, no risky patterns. Remember this is a best-practice " +
        "lint, not an official certification — AGENTS.md has no formal specification.</p></div>";
    }

    [["error", "Errors", errors], ["warning", "Warnings", warnings], ["suggestion", "Suggestions", suggestions]]
      .forEach(function (group) {
        var items = group[2].filter(function (i) { return i.category !== "security"; });
        if (!items.length) return;
        html += "<p class=\"group-title " + group[0] + "\">" + group[1] + "</p>";
        items.forEach(function (i) { html += issueHtml(i); });
      });

    html += "<p class=\"group-title security\">Security scan</p>";
    html += "<p class=\"security-verdict " + verdict.level + "\">" + escapeHtml(verdict.text) + "</p>";
    security.forEach(function (i) { html += issueHtml(i); });
    html += "<p class=\"security-foot\">Pattern matching only — a clean scan is not a security " +
      "guarantee. Always read instruction files from other people in full before letting an agent follow them.</p>";

    if (errors.length === 0 && warnings.length === 0) {
      var snippet = "[![AGENTS.md checked](https://skillmdvalidator.com/badge-agents-md.svg)]" +
        "(https://skillmdvalidator.com/agents-md-validator.html)";
      html += "<div class=\"badge-box\">" +
        "<img src=\"badge-agents-md.svg\" alt=\"AGENTS.md checked\" width=\"164\" height=\"20\">" +
        "<input class=\"badge-snippet\" readonly value=\"" + escapeHtml(snippet) + "\">" +
        "<button type=\"button\" class=\"badge-copy\" id=\"badge-copy-btn\">Copy</button>" +
        "<p class=\"badge-note\">Add this badge to your repository README to show the file was " +
        "checked here. It is self-declared — anyone can paste it — and it says “checked”, not " +
        "“verified”: AGENTS.md has no official specification to verify against.</p></div>";
    }

    report.innerHTML = html;
    var copyBtn = document.getElementById("badge-copy-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", function () {
        var box = report.querySelector(".badge-snippet");
        if (box) {
          box.select();
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(box.value);
          } else {
            document.execCommand("copy");
          }
          copyBtn.textContent = "Copied";
          setTimeout(function () { copyBtn.textContent = "Copy"; }, 1600);
        }
      });
    }
  }

  var validateBtn = document.getElementById("agents-validate-btn");
  if (validateBtn) validateBtn.addEventListener("click", render);
  input.addEventListener("input", render);

  var cleanBtn = document.getElementById("agents-load-clean");
  if (cleanBtn) cleanBtn.addEventListener("click", function () { input.value = CLEAN_EXAMPLE; render(); });
  var flawedBtn = document.getElementById("agents-load-flawed");
  if (flawedBtn) flawedBtn.addEventListener("click", function () { input.value = FLAWED_EXAMPLE; render(); });

  if (fileInput) {
    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (/claude/i.test(file.name)) {
        document.querySelectorAll("[data-file-type]").forEach(function (b) {
          if (b.getAttribute("data-file-type") === "claude") b.click();
        });
      }
      var reader = new FileReader();
      reader.onload = function () { input.value = String(reader.result || ""); render(); };
      reader.readAsText(file);
    });
  }
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initAgentsUI);
  } else {
    initAgentsUI();
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { analyzeAgentsMd: analyzeAgentsMd, securityVerdict: securityVerdict };
}
