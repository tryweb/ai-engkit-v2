import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  convertDocumentToMarkdown,
  handleMessage,
  handleToolCall,
  parseGoogleRef,
  truncateOutput,
  valuesToMarkdown,
  type GoogleMcpDeps,
  type GoogleTokenRecord,
} from "./google-docs-mcp";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

type FetchHandler = (url: string, init?: RequestInit) => Promise<Response> | Response;

function makeDeps(handler: FetchHandler, recordOverrides: Partial<GoogleTokenRecord> = {}, writeTokens = true) {
  const dir = mkdtempSync(join(tmpdir(), "gdocs-mcp-"));
  tmpDirs.push(dir);
  const tokensPath = join(dir, "tokens.json");
  const record: GoogleTokenRecord = {
    clientId: "cid",
    clientSecret: "secret",
    accessToken: "good-token",
    refreshToken: "refresh-1",
    accessExpiresAt: Date.now() + 3600_000,
    refreshTokenExpiresAt: null,
    connectedAt: Date.now(),
    email: "me@gmail.com",
    scopes: ["https://www.googleapis.com/auth/documents"],
    ...recordOverrides,
  };
  if (writeTokens) writeFileSync(tokensPath, JSON.stringify(record), { mode: 0o600 });
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as typeof fetch;
  const deps: GoogleMcpDeps = { fetch: fetchImpl, tokensPath, now: () => Date.now() };
  return { deps, calls, tokensPath, record };
}

function run(text: string, extra: Record<string, unknown> = {}) {
  return { textRun: { content: text, ...extra } };
}

const DOC_FIXTURE = {
  title: "Spec",
  tabs: [
    {
      tabProperties: { tabName: "Overview" },
      documentTab: {
        body: {
          content: [
            { paragraph: { paragraphStyle: { namedStyleType: "HEADING_1" }, elements: [run("Intro")] } },
            {
              paragraph: {
                elements: [
                  run("Hello "),
                  run("bold", { textStyle: { bold: true } }),
                  run(" and "),
                  run("docs", { textStyle: { italic: true, link: { url: "https://example.com" } } }),
                  run("\n"),
                ],
              },
            },
            { paragraph: { bullet: { nestingLevel: 0 }, elements: [run("First point")] } },
            {
              table: {
                tableRows: [
                  { tableCells: [{ content: [{ paragraph: { elements: [run("Name")] } }] }, { content: [{ paragraph: { elements: [run("Val|ue")] } }] }] },
                  { tableCells: [{ content: [{ paragraph: { elements: [run("Rows")] } }] }, { content: [{ paragraph: { elements: [run("3")] } }] }] },
                ],
              },
            },
          ],
        },
      },
    },
    {
      tabProperties: { tabName: "Details" },
      documentTab: {
        body: {
          content: [{ paragraph: { elements: [run("Deep content")] } }],
        },
      },
    },
  ],
};

describe("parseGoogleRef", () => {
  test("accepts doc URLs, u/<n> variant, and bare IDs", () => {
    expect(parseGoogleRef("https://docs.google.com/document/d/abc123XYZ_-/edit?tab=t.0", "doc")).toEqual({ kind: "doc", id: "abc123XYZ_-" });
    expect(parseGoogleRef("https://docs.google.com/document/u/0/d/abc123XYZ_-", "doc").id).toBe("abc123XYZ_-");
    expect(parseGoogleRef("abc123XYZ_-", "doc").id).toBe("abc123XYZ_-");
    expect(parseGoogleRef("https://docs.google.com/spreadsheets/d/sheet123XYZ/edit#gid=0", "sheet")).toEqual({ kind: "sheet", id: "sheet123XYZ" });
  });

  test("rejects wrong-kind, Slides, and garbage distinctly", () => {
    expect(() => parseGoogleRef("https://docs.google.com/spreadsheets/d/sheet123XYZ", "doc")).toThrow(/Sheets URL.*google_sheets_read/);
    expect(() => parseGoogleRef("https://docs.google.com/document/d/doc123XYZ", "sheet")).toThrow(/Docs URL.*google_docs_read/);
    expect(() => parseGoogleRef("https://docs.google.com/presentation/d/pres123XYZ", "doc")).toThrow(/Slides.*not supported/);
    expect(() => parseGoogleRef("https://example.com/nope", "doc")).toThrow(/Not a Google/);
    expect(() => parseGoogleRef("not a url at all", "doc")).toThrow(/Not a Google/);
    expect(() => parseGoogleRef("", "doc")).toThrow(/required/);
  });
});

describe("convertDocumentToMarkdown", () => {
  test("preserves headings, emphasis, links, lists, tables, and tabs", () => {
    const markdown = convertDocumentToMarkdown(DOC_FIXTURE);
    expect(markdown).toContain("# Spec");
    expect(markdown).toContain("# Intro");
    expect(markdown).toContain("**bold**");
    expect(markdown).toContain("[*docs*](https://example.com)");
    expect(markdown).toContain("- First point");
    expect(markdown).toContain("| Name | Val\\|ue |");
    expect(markdown).toContain("## Details");
    expect(markdown).toContain("Deep content");
  });

  test("legacy no-tabs body converts too", () => {
    const markdown = convertDocumentToMarkdown({
      title: "Legacy",
      body: { content: [{ paragraph: { elements: [{ inlineObjectElement: {} }, run("after image")] } }] },
    });
    expect(markdown).toContain("[image]after image");
  });

  test("truncation notice is explicit", () => {
    const truncated = truncateOutput("x".repeat(100_001));
    expect(truncated.endsWith("[Truncated: content continues beyond the returned output.]")).toBe(true);
    expect(truncateOutput("short")).toBe("short");
  });

  test("sheets values render as a padded markdown table", () => {
    const table = valuesToMarkdown([
      ["Name", "Qty"],
      ["a|b", 3],
      ["only-one"],
    ]);
    expect(table).toContain("| Name | Qty |");
    expect(table).toContain("| a\\|b | 3 |");
    expect(table).toContain("| only-one |  |");
    expect(valuesToMarkdown([])).toBe("(empty)");
  });
});

describe("token handling", () => {
  test("expired access token is refreshed and persisted", async () => {
    const { deps, tokensPath, calls } = makeDeps(
      (url) => {
        if (url.includes("oauth2.googleapis.com/token")) return jsonResponse({ access_token: "fresh-token", expires_in: 3600 });
        return jsonResponse(DOC_FIXTURE);
      },
      { accessToken: "stale", accessExpiresAt: Date.now() - 1000 },
    );
    const text = await handleToolCall("google_docs_read", { url_or_id: "https://docs.google.com/document/d/doc123XYZ" }, deps);
    expect(text).toContain("# Spec");
    expect(calls.some((c) => c.url.includes("oauth2.googleapis.com/token"))).toBe(true);
    const saved = JSON.parse(readFileSync(tokensPath, "utf-8"));
    expect(saved.accessToken).toBe("fresh-token");
    expect(saved.refreshToken).toBe("refresh-1");
  });

  test("rejected refresh token reports reauthorization", async () => {
    const { deps } = makeDeps(() => jsonResponse({ error: "invalid_grant" }, 400), {
      accessToken: "stale",
      accessExpiresAt: Date.now() - 1000,
    });
    await expect(handleToolCall("google_docs_read", { url_or_id: "doc123XYZ" }, deps)).rejects.toThrow(/expired or was revoked.*Reconnect/);
  });

  test("missing token file reports not connected", async () => {
    const { deps } = makeDeps(() => jsonResponse(DOC_FIXTURE), {}, false);
    await expect(handleToolCall("google_docs_read", { url_or_id: "doc123XYZ" }, deps)).rejects.toThrow(/not connected.*Admin UI/);
  });

  test("403/404 map to permission/not-found errors naming the account", async () => {
    const forbidden = makeDeps(() => jsonResponse({ error: "forbidden" }, 403));
    await expect(handleToolCall("google_docs_read", { url_or_id: "doc123XYZ" }, forbidden.deps)).rejects.toThrow(/403.*me@gmail\.com/);
    const missing = makeDeps(() => jsonResponse({ error: "not found" }, 404));
    await expect(handleToolCall("google_docs_read", { url_or_id: "doc123XYZ" }, missing.deps)).rejects.toThrow(/not found \(404\).*me@gmail\.com/);
  });
});

describe("google_docs_write", () => {
  test("append sends insertText at endOfSegment and reports revision", async () => {
    const { deps, calls } = makeDeps(() => jsonResponse({ writeControl: { requiredRevisionId: "rev-2" } }));
    const text = await handleToolCall(
      "google_docs_write",
      { url_or_id: "doc123XYZ", operation: "append", text: "New line" },
      deps,
    );
    const call = calls.find((c) => c.url.includes(":batchUpdate"));
    expect(call).toBeTruthy();
    const body = JSON.parse(String(call?.init?.body));
    expect(body.requests).toEqual([{ insertText: { text: "New line", endOfSegmentLocation: { segmentId: "" } } }]);
    expect(text).toContain("rev-2");
  });

  test("replace_all sends containsText/replaceText and reports occurrences", async () => {
    const { deps, calls } = makeDeps(() => jsonResponse({ replies: [{ replaceAllText: { occurrencesChanged: 3 } }], writeControl: {} }));
    const text = await handleToolCall(
      "google_docs_write",
      { url_or_id: "https://docs.google.com/document/d/doc123XYZ", operation: "replace_all", search_text: "TBD", replace_text: "Done", match_case: true },
      deps,
    );
    const body = JSON.parse(String(calls.find((c) => c.url.includes(":batchUpdate"))?.init?.body));
    expect(body.requests[0].replaceAllText).toEqual({ containsText: { text: "TBD", matchCase: true }, replaceText: "Done" });
    expect(text).toContain("Occurrences changed: 3");
  });

  test("empty payloads and unknown operations are rejected before any API call", async () => {
    const { deps, calls } = makeDeps(() => jsonResponse({}));
    await expect(handleToolCall("google_docs_write", { url_or_id: "doc123XYZ", operation: "append", text: "" }, deps)).rejects.toThrow(/required/);
    await expect(handleToolCall("google_docs_write", { url_or_id: "doc123XYZ", operation: "replace_all", search_text: "" }, deps)).rejects.toThrow(/required/);
    await expect(handleToolCall("google_docs_write", { url_or_id: "doc123XYZ", operation: "delete_range", text: "x" }, deps)).rejects.toThrow(/operation must be/);
    expect(calls.some((c) => c.url.includes(":batchUpdate"))).toBe(false);
  });
});

describe("google_sheets_read/write", () => {
  test("no-range read resolves the first sheet then reads its values", async () => {
    const { deps, calls } = makeDeps((url) => {
      if (url.includes("fields=")) return jsonResponse({ sheets: [{ properties: { title: "Budget" } }] });
      return jsonResponse({ values: [["Item", "Cost"], ["Wheel", "$20"]] });
    });
    const text = await handleToolCall("google_sheets_read", { url_or_id: "https://docs.google.com/spreadsheets/d/sheet123XYZ/edit" }, deps);
    expect(text).toContain("## Budget");
    expect(text).toContain("| Wheel | $20 |");
    expect(calls).toHaveLength(2);
  });

  test("no-range read skips non-grid sheets to the first grid sheet", async () => {
    const { deps, calls } = makeDeps((url) => {
      if (url.includes("fields=")) {
        return jsonResponse({
          sheets: [
            { properties: { title: "Chart", sheetType: "OBJECT" } },
            { properties: { title: "Data", sheetType: "GRID", gridProperties: { rowCount: 10, columnCount: 3 } } },
          ],
        });
      }
      return jsonResponse({ values: [["a", "b"]] });
    });
    const text = await handleToolCall("google_sheets_read", { url_or_id: "sheet123XYZ" }, deps);
    expect(text).toContain("## Data");
    expect(calls[1].url).toContain(encodeURIComponent("'Data'"));
  });

  test("range read goes straight to values.get with the encoded range", async () => {
    const { deps, calls } = makeDeps(() => jsonResponse({ values: [["1", "2"]] }));
    const text = await handleToolCall("google_sheets_read", { url_or_id: "sheet123XYZ", range: "Budget!B2:C2" }, deps);
    expect(text).toContain("## Budget");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain(encodeURIComponent("Budget!B2:C2"));
  });

  test("update writes values with USER_ENTERED by default and echoes the range", async () => {
    const { deps, calls } = makeDeps(() => jsonResponse({ updatedRange: "Budget!B2:C2", updatedRows: 1, updatedColumns: 2, updatedCells: 2 }));
    const text = await handleToolCall(
      "google_sheets_write",
      { url_or_id: "sheet123XYZ", range: "Budget!B2:C2", values: [["x", "y"]] },
      deps,
    );
    const call = calls[0];
    expect(call.init?.method).toBe("PUT");
    expect(call.url).toContain("valueInputOption=USER_ENTERED");
    expect(JSON.parse(String(call.init?.body))).toEqual({ range: "Budget!B2:C2", majorDimension: "ROWS", values: [["x", "y"]] });
    expect(text).toContain("Budget!B2:C2");
    expect(text).toContain("2 cells");
  });

  test("RAW is honored and append uses INSERT_ROWS", async () => {
    const { deps, calls } = makeDeps(() => jsonResponse({ tableRange: "Budget!A1:B2", updates: { updatedRange: "Budget!A3:B3", updatedRows: 1, updatedCells: 2 } }));
    const text = await handleToolCall(
      "google_sheets_write",
      { url_or_id: "sheet123XYZ", range: "Budget!A1:B2", values: [["=1+2", "z"]], mode: "append", value_input_option: "RAW" },
      deps,
    );
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].url).toContain(":append");
    expect(calls[0].url).toContain("valueInputOption=RAW");
    expect(calls[0].url).toContain("insertDataOption=INSERT_ROWS");
    expect(text).toContain("Budget!A3:B3");
  });

  test("values that do not fit a bounded range and missing range are rejected preflight", async () => {
    const { deps, calls } = makeDeps(() => jsonResponse({}));
    await expect(
      handleToolCall("google_sheets_write", { url_or_id: "sheet123XYZ", range: "Budget!B2:C3", values: [[1], [2], [3]] }, deps),
    ).rejects.toThrow(/do not fit/);
    await expect(handleToolCall("google_sheets_write", { url_or_id: "sheet123XYZ", values: [[1]] }, deps)).rejects.toThrow(/"range" is required/);
    await expect(handleToolCall("google_sheets_write", { url_or_id: "sheet123XYZ", range: "A1", values: "nope" }, deps)).rejects.toThrow(/non-empty array/);
    expect(calls).toHaveLength(0);
  });
});

describe("MCP protocol", () => {
  test("initialize echoes protocol version, tools/list exposes exactly the four tools", async () => {
    const { deps } = makeDeps(() => jsonResponse({}));
    const init = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-01-01" } }, deps);
    expect(init?.result).toMatchObject({ protocolVersion: "2025-01-01", serverInfo: { name: "google-docs" } });
    const list = await handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list" }, deps);
    const names = (list?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    expect(names).toEqual(["google_docs_read", "google_docs_write", "google_sheets_read", "google_sheets_write"]);
    const notification = await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, deps);
    expect(notification).toBeNull();
    const unknown = await handleMessage({ jsonrpc: "2.0", id: 3, method: "resources/list" }, deps);
    expect(unknown?.error).toMatchObject({ code: -32601 });
  });

  test("tools/call returns content text without token material, and tool errors as isError", async () => {
    const { deps } = makeDeps(() => jsonResponse(DOC_FIXTURE));
    const response = await handleMessage(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "google_docs_read", arguments: { url_or_id: "doc123XYZ" } } },
      deps,
    );
    const result = response?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(result.isError).toBe(false);
    expect(result.content[0].text).toContain("# Spec");
    expect(result.content[0].text).not.toContain("good-token");
    expect(result.content[0].text).not.toContain("refresh-1");

    const disconnected = makeDeps(() => jsonResponse({}), {}, false);
    const failed = await handleMessage(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "google_docs_read", arguments: { url_or_id: "doc123XYZ" } } },
      disconnected.deps,
    );
    const failedResult = failed?.result as { content: Array<{ text: string }>; isError: boolean };
    expect(failedResult.isError).toBe(true);
    expect(failedResult.content[0].text).toContain("not connected");
  });
});
