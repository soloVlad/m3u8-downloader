import type { FFmpeg } from "@ffmpeg/ffmpeg";

export type HlsProgressEvent = {
  phase: "playlist" | "segment";
  inputLabel: "video" | "audio";
  completed: number;
  total: number;
  currentTarget: string;
};

type PreparedHlsInput = {
  manifestPath: string;
  manifestUrl: string;
  segmentCount: number;
};

type PrepareHlsInputParams = {
  ffmpeg: FFmpeg;
  inputUrl: string;
  inputLabel: "video" | "audio";
  jobDir: string;
  signal?: AbortSignal;
  onProgress?: (event: HlsProgressEvent) => void;
};

const MAX_MASTER_REDIRECTS = 3;

const toErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Unknown error";

const sanitizeName = (value: string): string =>
  value.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || "file";

const localNameForUri = (index: number, inputLabel: "video" | "audio", uri: string): string => {
  const pathname = new URL(uri).pathname;
  const rawExtension = pathname.includes(".") ? pathname.split(".").pop() ?? "" : "";
  const extension = rawExtension && /^[a-z0-9]{1,5}$/i.test(rawExtension) ? rawExtension : "bin";

  return `${inputLabel}-${index.toString().padStart(4, "0")}.${extension}`;
};

const fetchText = async (url: string, signal?: AbortSignal): Promise<string> => {
  let response: Response;

  try {
    response = await fetch(url, { signal });
  } catch (error) {
    throw new Error(
      `Could not fetch playlist at ${url}. The source may block browser access with CORS or require authentication. ${toErrorMessage(
        error,
      )}`,
    );
  }

  if (!response.ok) {
    throw new Error(`Playlist request failed for ${url} with HTTP ${response.status}.`);
  }

  return await response.text();
};

const fetchBinary = async (url: string, signal?: AbortSignal): Promise<Uint8Array> => {
  let response: Response;

  try {
    response = await fetch(url, { signal });
  } catch (error) {
    throw new Error(
      `Could not fetch media segment ${url}. The source may block browser access with CORS or require authentication. ${toErrorMessage(
        error,
      )}`,
    );
  }

  if (!response.ok) {
    throw new Error(`Segment request failed for ${url} with HTTP ${response.status}.`);
  }

  return new Uint8Array(await response.arrayBuffer());
};

const isMediaPlaylist = (content: string): boolean =>
  /#EXTINF:|#EXT-X-MAP:|#EXT-X-TARGETDURATION:/m.test(content);

const getMasterChildUrl = (manifestUrl: string, content: string): string | null => {
  const lines = content.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim();
    if (!line || line.startsWith("#EXT-X-I-FRAME-STREAM-INF")) {
      continue;
    }

    if (line.startsWith("#EXT-X-STREAM-INF")) {
      const nextLine = lines[index + 1]?.trim();
      if (nextLine && !nextLine.startsWith("#")) {
        return new URL(nextLine, manifestUrl).toString();
      }
    }
  }

  return null;
};

const resolveMediaPlaylist = async (
  inputUrl: string,
  signal?: AbortSignal,
): Promise<{ manifestUrl: string; manifestContent: string }> => {
  let currentUrl = inputUrl;

  for (let depth = 0; depth <= MAX_MASTER_REDIRECTS; depth += 1) {
    const manifestContent = await fetchText(currentUrl, signal);

    if (isMediaPlaylist(manifestContent)) {
      return { manifestUrl: currentUrl, manifestContent };
    }

    const childUrl = getMasterChildUrl(currentUrl, manifestContent);
    if (!childUrl) {
      throw new Error(
        `The playlist at ${currentUrl} looks like a master playlist, but no playable media variant could be found.`,
      );
    }

    currentUrl = childUrl;
  }

  throw new Error(`Too many nested HLS playlists while resolving ${inputUrl}.`);
};

const rewriteUriAttributes = (
  line: string,
  manifestUrl: string,
  replacements: Map<string, string>,
  addReference: (absoluteUrl: string) => void,
): string =>
  line.replace(/URI="([^"]+)"/g, (_match, rawUri: string) => {
    const absoluteUrl = new URL(rawUri, manifestUrl).toString();
    addReference(absoluteUrl);
    const localPath = replacements.get(absoluteUrl);

    return `URI="${localPath ?? rawUri}"`;
  });

export const prepareHlsInput = async ({
  ffmpeg,
  inputUrl,
  inputLabel,
  jobDir,
  signal,
  onProgress,
}: PrepareHlsInputParams): Promise<PreparedHlsInput> => {
  const { manifestUrl, manifestContent } = await resolveMediaPlaylist(inputUrl, signal);
  const inputDir = `${jobDir}/${inputLabel}`;
  const manifestPath = `${inputDir}/index.m3u8`;

  await ffmpeg.createDir(inputDir);

  const lines = manifestContent.split(/\r?\n/);
  const resources: string[] = [];
  const seenResources = new Set<string>();

  const addReference = (absoluteUrl: string): void => {
    if (seenResources.has(absoluteUrl)) {
      return;
    }

    seenResources.add(absoluteUrl);
    resources.push(absoluteUrl);
  };

  for (const line of lines) {
    const trimmedLine = line.trim();
    if (!trimmedLine) {
      continue;
    }

    if (!trimmedLine.startsWith("#")) {
      addReference(new URL(trimmedLine, manifestUrl).toString());
      continue;
    }

    if (trimmedLine.includes('URI="')) {
      rewriteUriAttributes(trimmedLine, manifestUrl, new Map(), addReference);
    }
  }

  const replacements = new Map<string, string>();
  resources.forEach((absoluteUrl, index) => {
    replacements.set(absoluteUrl, localNameForUri(index + 1, inputLabel, absoluteUrl));
  });

  let completed = 0;

  for (const absoluteUrl of resources) {
    onProgress?.({
      phase: completed === 0 ? "playlist" : "segment",
      inputLabel,
      completed,
      total: resources.length,
      currentTarget: absoluteUrl,
    });

    const localName = replacements.get(absoluteUrl);
    if (!localName) {
      throw new Error(`Could not allocate a local file for ${absoluteUrl}.`);
    }

    const data = await fetchBinary(absoluteUrl, signal);
    await ffmpeg.writeFile(`${inputDir}/${localName}`, data);
    completed += 1;

    onProgress?.({
      phase: "segment",
      inputLabel,
      completed,
      total: resources.length,
      currentTarget: absoluteUrl,
    });
  }

  const rewrittenLines = lines.map((line) => {
    const trimmedLine = line.trim();
    if (!trimmedLine) {
      return line;
    }

    if (!trimmedLine.startsWith("#")) {
      const absoluteUrl = new URL(trimmedLine, manifestUrl).toString();
      return replacements.get(absoluteUrl) ?? trimmedLine;
    }

    if (trimmedLine.includes('URI="')) {
      return rewriteUriAttributes(line, manifestUrl, replacements, () => undefined);
    }

    return line;
  });

  await ffmpeg.writeFile(manifestPath, rewrittenLines.join("\n"));

  return {
    manifestPath,
    manifestUrl,
    segmentCount: resources.length,
  };
};

export const buildSuggestedName = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    return "downloaded-video";
  }

  return sanitizeName(trimmed.replace(/\.mp4$/i, ""));
};
