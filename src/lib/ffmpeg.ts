import { FFmpeg } from "@ffmpeg/ffmpeg";
import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import { prepareHlsInput, type HlsProgressEvent } from "./hls";

type FfmpegLog = {
  message: string;
};

export type MergeStage =
  | "idle"
  | "loading-ffmpeg"
  | "fetching-video"
  | "fetching-audio"
  | "muxing"
  | "preparing-download";

export type MergeProgress = {
  stage: MergeStage;
  message: string;
  detail?: string;
};

type MergeInputs = {
  audioUrl: string;
  videoUrl: string;
  outputFileName: string;
  signal?: AbortSignal;
  onProgress?: (progress: MergeProgress) => void;
};

const ffmpeg = new FFmpeg();

let ffmpegLoadPromise: Promise<void> | null = null;

const toErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Unknown error";

const sanitizeOutputFileName = (value: string): string => {
  const withoutExtension = value.trim().replace(/\.mp4$/i, "");
  const safeBaseName = withoutExtension.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "") || "merged-video";
  return `${safeBaseName}.mp4`;
};

const truncateLogDetail = (value: string): string => {
  if (value.length <= 180) {
    return value;
  }

  return `${value.slice(0, 177)}...`;
};

const createDownload = (fileName: string, data: Uint8Array): void => {
  const blob = new Blob([data.slice().buffer], { type: "video/mp4" });
  const downloadUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");

  anchor.href = downloadUrl;
  anchor.download = fileName;
  anchor.click();

  setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
};

const ensureLoaded = async (onProgress?: (progress: MergeProgress) => void): Promise<void> => {
  if (ffmpeg.loaded) {
    return;
  }

  if (!ffmpegLoadPromise) {
    ffmpegLoadPromise = (async () => {
      onProgress?.({
        stage: "loading-ffmpeg",
        message: "Loading ffmpeg core in your browser...",
      });

      await ffmpeg.load({
        coreURL,
        wasmURL,
      });
    })().catch((error) => {
      ffmpegLoadPromise = null;
      throw error;
    });
  }

  await ffmpegLoadPromise;
};

const emitHlsProgress = (
  event: HlsProgressEvent,
  onProgress?: (progress: MergeProgress) => void,
): void => {
  const stage = event.inputLabel === "video" ? "fetching-video" : "fetching-audio";
  const noun = event.inputLabel === "video" ? "video" : "audio";

  onProgress?.({
    stage,
    message: `Fetching ${noun} playlist and segments (${event.completed}/${event.total})`,
    detail: truncateLogDetail(event.currentTarget),
  });
};

export const mergeHlsToMp4 = async ({
  audioUrl,
  videoUrl,
  outputFileName,
  signal,
  onProgress,
}: MergeInputs): Promise<void> => {
  const jobName = `job-${Date.now()}`;
  const jobDir = `/${jobName}`;
  const finalFileName = sanitizeOutputFileName(outputFileName);
  const outputPath = `${jobDir}/${finalFileName}`;
  let latestLogLine = "";

  const logHandler = ({ message }: FfmpegLog): void => {
    latestLogLine = message.trim() || latestLogLine;
  };

  ffmpeg.on("log", logHandler);

  try {
    await ensureLoaded(onProgress);
    await ffmpeg.createDir(jobDir);

    const videoInput = await prepareHlsInput({
      ffmpeg,
      inputUrl: videoUrl,
      inputLabel: "video",
      jobDir,
      signal,
      onProgress: (event) => emitHlsProgress(event, onProgress),
    });

    const audioInput = await prepareHlsInput({
      ffmpeg,
      inputUrl: audioUrl,
      inputLabel: "audio",
      jobDir,
      signal,
      onProgress: (event) => emitHlsProgress(event, onProgress),
    });

    onProgress?.({
      stage: "muxing",
      message: `Merging ${videoInput.segmentCount + audioInput.segmentCount} downloaded media files into MP4...`,
      detail: `${videoInput.manifestUrl} + ${audioInput.manifestUrl}`,
    });

    const exitCode = await ffmpeg.exec(
      [
        "-protocol_whitelist",
        "file,crypto,data",
        "-allowed_extensions",
        "ALL",
        "-i",
        videoInput.manifestPath,
        "-protocol_whitelist",
        "file,crypto,data",
        "-allowed_extensions",
        "ALL",
        "-i",
        audioInput.manifestPath,
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        outputPath,
      ],
      -1,
      { signal },
    );

    if (exitCode !== 0) {
      throw new Error(
        `ffmpeg exited with code ${exitCode}.${latestLogLine ? ` Last log line: ${latestLogLine}` : ""}`,
      );
    }

    onProgress?.({
      stage: "preparing-download",
      message: "Preparing MP4 download...",
    });

    const fileData = await ffmpeg.readFile(outputPath);
    if (!(fileData instanceof Uint8Array) || fileData.byteLength === 0) {
      throw new Error("ffmpeg produced an empty output file.");
    }

    createDownload(finalFileName, fileData);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }

    throw new Error(toErrorMessage(error));
  } finally {
    ffmpeg.off("log", logHandler);
  }
};
