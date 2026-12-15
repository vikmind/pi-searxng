import { keyHint, type AgentToolResult, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { search, type SearchResult } from "./searxng.js";
import { fetchContent } from "./extract.js";
import { isGitHubUrl, cloneRepo, type RepoFile } from "./github.js";

const searchCache = new Map<string, { query: string; results: SearchResult[] }>();

interface WebSearchDetails {
  searchId?: string;
  resultCount?: number;
  query?: string;
  results?: SearchResult[];
  error?: string;
}

interface FetchDetails {
  url?: string;
  error?: string;
  localPath?: string;
  fileCount?: number;
  files?: string[];
  totalFiles?: number;
  title?: string;
  truncated?: boolean;
  length?: number;
}

// How many search results to show in the collapsed preview (full list when expanded).
const COLLAPSED_RESULTS = 3;

function generateId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function formatSearchResults(results: SearchResult[]): string {
  if (results.length === 0) return "No results found.";
  return results.map((r, i) =>
    `${i + 1}. **${r.title}**\n   ${r.url}\n   ${r.snippet.slice(0, 200)}${r.snippet.length > 200 ? "..." : ""}`
  ).join("\n\n");
}

function plural(count: number, singular: string, pluralForm?: string): string {
  return `${count} ${count === 1 ? singular : pluralForm || singular + "s"}`;
}

// Renders the search-result list for the TUI. Collapsed shows the top few
// results (title + full URL); expanded shows every result with its snippet.
function renderResultsList(results: SearchResult[], theme: any, expanded: boolean): string {
  if (results.length === 0) {
    return theme.fg("dim", "No results found.");
  }
  const shown = expanded ? results : results.slice(0, COLLAPSED_RESULTS);
  const lines: string[] = [];
  for (let i = 0; i < shown.length; i++) {
    const r = shown[i];
    lines.push(theme.fg("accent", `${i + 1}. ${r.title}`));
    lines.push(`   ${theme.fg("dim", r.url)}`);
    if (expanded && r.snippet) {
      const snippet = r.snippet.slice(0, 300);
      lines.push(`   ${theme.fg("dim", snippet + (r.snippet.length > 300 ? "..." : ""))}`);
    }
  }
  if (!expanded && results.length > shown.length) {
    lines.push(theme.fg("muted", `... and ${results.length - shown.length} more`));
  }
  return lines.join("\n");
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Web Search",
    description: "Search the web using SearXNG",
    parameters: Type.Object({
      query: Type.String({ description: "Search query" }),
      limit: Type.Optional(Type.Number({ description: "Max results", default: 10 }))
    }),

    async execute(_id, params, signal): Promise<AgentToolResult<WebSearchDetails>> {
      if (signal?.aborted) {
        return { content: [{ type: "text", text: "Aborted" }], details: {} };
      }

      try {
        const { results } = await search(params.query, params.limit);
        const searchId = generateId();
        searchCache.set(searchId, { query: params.query, results });

        return {
          content: [{ type: "text", text: formatSearchResults(results) }],
          details: { searchId, resultCount: results.length, query: params.query, results }
        };
      } catch (err) {
        return {
          content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }],
          details: { error: err instanceof Error ? err.message : String(err) }
        };
      }
    },

    renderCall(args, theme, _context) {
      const q = args.query || "";
      return new Text(theme.fg("toolTitle", "search ") + theme.fg("accent", `"${q}"`), 0, 0);
    },

    renderResult(result, { expanded, isPartial }, theme, _context) {
      if (isPartial) {
        return new Text(theme.fg("warning", "Searching..."), 0, 0);
      }
      const details = (result.details ?? {}) as any;
      if (details.error) {
        return new Text(theme.fg("error", `Error: ${details.error}`), 0, 0);
      }
      const results = details.results || [];
      const count = details.resultCount ?? results.length;
      let text = theme.fg("success", `✓ ${plural(count, "result")}`);
      if (!expanded) {
        text += ` ${theme.fg("muted", `(${keyHint("app.tools.expand", "to expand")})`)}`;
      }
      text += "\n" + renderResultsList(results, theme, expanded);
      return new Text(text, 0, 0);
    }
  });

  pi.registerTool({
    name: "fetch_content",
    label: "Fetch Content",
    description: "Fetch URL content. Automatically clones GitHub repos.",
    parameters: Type.Object({
      url: Type.String({ description: "URL to fetch" })
    }),

    async execute(_id, params, signal): Promise<AgentToolResult<FetchDetails>> {
      if (signal?.aborted) {
        return { content: [{ type: "text", text: "Aborted" }], details: {} };
      }

      if (isGitHubUrl(params.url)) {
        const repo = await cloneRepo(params.url);

        if (!repo) {
          return {
            content: [{ type: "text", text: "Failed to clone repository" }],
            details: { error: "Clone failed", url: params.url }
          };
        }

        const output = `## Repository Cloned\n\n**Path:** \`${repo.localPath}\`\n\n**Files (${repo.files.length}):**\n${formatRepoFiles(repo.files)}\n\n---\n\nUse \`read\` tool to explore files.`;

        return {
          content: [{ type: "text", text: output }],
          details: {
            localPath: repo.localPath,
            fileCount: repo.files.length,
            files: repo.files.slice(0, 30).map(f => f.path),
            totalFiles: repo.files.length,
            url: params.url
          }
        };
      }

      const result = await fetchContent(params.url);

      if (result.error) {
        return {
          content: [{ type: "text", text: `Error: ${result.error}` }],
          details: { error: result.error, url: result.url }
        };
      }

      const truncated = result.content.length > 30000;
      const content = truncated
        ? result.content.slice(0, 30000) + "\n\n[Content truncated...]"
        : result.content;

      return {
        content: [{ type: "text", text: content }],
        details: { title: result.title, url: result.url, truncated, length: result.content.length }
      };
    },

    renderCall(args, theme, _context) {
      const url = args.url || "";
      const isGH = isGitHubUrl(url);
      const prefix = isGH ? "clone " : "fetch ";
      const color = isGH ? "warning" : "accent";
      return new Text(theme.fg("toolTitle", prefix) + theme.fg(color, url), 0, 0);
    },

    renderResult(result, { expanded, isPartial }, theme, _context) {
      if (isPartial) {
        return new Text(theme.fg("warning", "Fetching..."), 0, 0);
      }
      const details = (result.details ?? {}) as any;
      if (details.error) {
        return new Text(theme.fg("error", `Error: ${details.error}`), 0, 0);
      }

      // GitHub clone
      if (details.localPath) {
        const fileCount = details.fileCount ?? 0;
        const fileList = details.files || [];
        const total = details.totalFiles ?? fileCount;
        let text = theme.fg("success", `✓ cloned — ${plural(fileCount, "file")}`);
        if (!expanded) {
          text += ` ${theme.fg("muted", `(${keyHint("app.tools.expand", "to expand")})`)}`;
        }
        text += `\n${theme.fg("dim", details.localPath)}`;
        if (expanded) {
          for (const f of fileList) {
            text += `\n${theme.fg("dim", `  - ${f}`)}`;
          }
          if (total > fileList.length) {
            text += `\n${theme.fg("muted", `  ... and ${total - fileList.length} more files`)}`;
          }
        }
        return new Text(text, 0, 0);
      }

      // Regular fetch
      const title = details.title || details.url || "fetched";
      const length = details.length ?? 0;
      let text = theme.fg("success", `✓ fetched — ${title} (${length} chars)`);
      if (details.truncated) {
        text += theme.fg("warning", " [truncated]");
      }
      if (!expanded) {
        text += ` ${theme.fg("muted", `(${keyHint("app.tools.expand", "to expand")})`)}`;
      }

      const textContent = result.content.find((c) => c.type === "text");
      if (textContent && textContent.type === "text" && textContent.text.trim()) {
        if (expanded) {
          const lines = textContent.text.trim().split("\n");
          text += "\n" + lines.map((line) => theme.fg("dim", line)).join("\n");
        } else {
          const firstLine = textContent.text.trim().split("\n")[0].trim();
          const preview = firstLine.length > 100 ? firstLine.slice(0, 97) + "..." : firstLine;
          text += `\n${theme.fg("dim", preview)}`;
        }
      }
      return new Text(text, 0, 0);
    }
  });

  pi.registerTool({
    name: "get_search_results",
    label: "Get Search Results",
    description: "Retrieve previous search results by ID",
    parameters: Type.Object({
      searchId: Type.String()
    }),

    async execute(_id, params): Promise<AgentToolResult<WebSearchDetails>> {
      const cached = searchCache.get(params.searchId);
      if (!cached) {
        return {
          content: [{ type: "text", text: "Search not found" }],
          details: { error: "Search not found", searchId: params.searchId }
        };
      }
      return {
        content: [{ type: "text", text: `Query: "${cached.query}"\n\n${formatSearchResults(cached.results)}` }],
        details: { searchId: params.searchId, query: cached.query, resultCount: cached.results.length, results: cached.results }
      };
    },

    renderCall(args, theme, _context) {
      const id = args.searchId || "";
      return new Text(theme.fg("toolTitle", "results ") + theme.fg("accent", id), 0, 0);
    },

    renderResult(result, { expanded, isPartial }, theme, _context) {
      if (isPartial) {
        return new Text(theme.fg("warning", "Loading..."), 0, 0);
      }
      const details = (result.details ?? {}) as any;
      if (details.error) {
        return new Text(theme.fg("error", `Error: ${details.error}`), 0, 0);
      }
      const results = details.results || [];
      const count = details.resultCount ?? results.length;
      let text = theme.fg("success", `✓ ${plural(count, "result")}`);
      if (!expanded) {
        text += ` ${theme.fg("muted", `(${keyHint("app.tools.expand", "to expand")})`)}`;
      }
      text += "\n" + renderResultsList(results, theme, expanded);
      return new Text(text, 0, 0);
    }
  });
}

function formatRepoFiles(files: RepoFile[]): string {
  return files.slice(0, 30).map(f => `- ${f.path}`).join("\n") +
    (files.length > 30 ? `\n... and ${files.length - 30} more files` : "");
}
