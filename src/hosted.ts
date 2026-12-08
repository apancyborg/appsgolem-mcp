/**
 * Hosted (remote) server for https://appsgolem.com/mcp — one McpServer per request.
 *
 *   With an API key (Authorization: Bearer ag_live_…) → the three API tools,
 *   identical to the stdio server.
 *   Without a key → `prepare_youtube_clip` only: a no-auth tool that returns a
 *   cutter link with the video and times pre-filled. The user finishes the cut on
 *   the website. This exists because ChatGPT's custom MCP servers support only
 *   OAuth or no authentication — not API keys.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ApiClient, type Dict } from "./client.js";
import { registerApiTools, VERSION } from "./server-core.js";

// The website's 38 interface languages (Django settings.LANGUAGES).
export const SITE_LANGUAGES = new Set(
  ("en ar bg ca zh-tw hr cs da nl et fi fr de el he hi hu id it ja ko lv lt no fa " +
    "pl pt ro ru sr sk sl sv es th tr uk vi").split(" "),
);
const YOUTUBE_HOSTS = new Set([
  "youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be",
]);
// "SS", "MM:SS" or "HH:MM:SS", optional .mmm — the same shapes the cutter accepts.
const TIMESTAMP = /^(\d+|\d{1,3}:\d{1,2}|\d{1,3}:\d{1,2}:\d{1,2})(\.\d{1,3})?$/;

export interface ClipLinkArgs {
  url: string;
  start?: string | null;
  end?: string | null;
  language?: string | null;
}

/** Build the pre-filled cutter link, or `{ error }` for input we won't forward. */
export function clipLink(base: string, args: ClipLinkArgs): Dict {
  let video: URL;
  try {
    video = new URL(args.url);
  } catch {
    return { error: "invalid_url", message: "url must be a full YouTube link, e.g. https://www.youtube.com/watch?v=…" };
  }
  if (!/^https?:$/.test(video.protocol) || !YOUTUBE_HOSTS.has(video.hostname.toLowerCase())) {
    return { error: "invalid_url", message: "Only YouTube links (youtube.com or youtu.be) are supported." };
  }
  for (const key of ["start", "end"] as const) {
    const v = args[key];
    if (v != null && v !== "" && !TIMESTAMP.test(v)) {
      return { error: "invalid_timestamp", message: `${key} must look like "SS", "MM:SS" or "HH:MM:SS" (optional .mmm).` };
    }
  }
  const lang = args.language && SITE_LANGUAGES.has(args.language.toLowerCase())
    ? args.language.toLowerCase() : "en";
  const link = new URL(`/${lang}/cut-youtube-video/`, base);
  link.searchParams.set("url", video.toString());
  if (args.start) link.searchParams.set("start", args.start);
  if (args.end) link.searchParams.set("end", args.end);
  // Attribute revenue from this tool in the site's acquisition reports.
  link.searchParams.set("utm_source", "appsgolem_mcp");
  link.searchParams.set("utm_medium", "mcp");
  link.searchParams.set("utm_campaign", "prepare_clip");
  return {
    cut_url: link.toString(),
    video_url: video.toString(),
    start: args.start ?? null,
    end: args.end ?? null,
    next_step:
      "Give the user cut_url. It opens the AppsGolem cutter with this video and these times " +
      "pre-filled; they sign in or create an account and download the clip there (MP4 up to " +
      "4K, or MP3). It is a paid tool — prices: " + new URL("/en/pricing", base).toString(),
  };
}

function asResult(obj: Dict) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(obj, null, 2) }],
    structuredContent: obj,
    ...(obj.error ? { isError: true } : {}),
  };
}

export function registerLinkTool(srv: McpServer, base: string): void {
  srv.registerTool(
    "prepare_youtube_clip",
    {
      title: "Prepare a YouTube clip on AppsGolem",
      description:
        "Get a link that opens the AppsGolem YouTube cutter with a video and start/end times " +
        "already filled in, so the user can download just that part (MP4 up to 4K, or MP3) " +
        "without a watermark. Use it when someone wants a specific part of a YouTube video. " +
        "The user completes the download on appsgolem.com (paid, account required).",
      inputSchema: {
        url: z.string().describe("The YouTube video link (youtube.com/watch, youtu.be, or Shorts)."),
        start: z.string().nullish().describe('Clip start: "SS", "MM:SS" or "HH:MM:SS", optional .mmm.'),
        end: z.string().nullish().describe('Clip end: "SS", "MM:SS" or "HH:MM:SS", optional .mmm.'),
        language: z.string().nullish().describe(
          'The user\'s language code for the page, e.g. "en", "es", "ja", "zh-tw" (default "en").',
        ),
      },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (args) => asResult(clipLink(base, args)),
  );
}

/** A fresh server for one HTTP request. The API base comes from server config,
 *  never from the request, so the endpoint can't be pointed at other hosts. */
export function buildServer(apiKey: string | undefined, base: string): McpServer {
  const srv = new McpServer({ name: "appsgolem", version: VERSION });
  if (apiKey) {
    registerApiTools(srv, () => new ApiClient(apiKey, { baseUrl: base }));
  } else {
    registerLinkTool(srv, base);
  }
  return srv;
}
