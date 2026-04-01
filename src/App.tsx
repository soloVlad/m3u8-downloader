import { useMemo, useRef, useState } from "react";
import { buildSuggestedName } from "./lib/hls";
import { mergeHlsToMp4, type MergeProgress } from "./lib/ffmpeg";

type FormState = {
  videoUrl: string;
  audioUrl: string;
  outputName: string;
};

const initialVideoUrl = "";
const initialAudioUrl = "";

const asBrowserUrl = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("Please provide both audio and video playlist URLs.");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`"${trimmed}" is not a valid URL.`);
  }

  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error(`Only http and https URLs are supported. Received ${parsed.protocol}.`);
  }

  return parsed.toString();
};

const inferDefaultFileName = (videoUrl: string, audioUrl: string): string => {
  try {
    const source = new URL(videoUrl.trim() || audioUrl.trim());
    const lastSegment = source.pathname.split("/").filter(Boolean).pop() ?? "";
    if (lastSegment) {
      return buildSuggestedName(lastSegment.replace(/\.m3u8$/i, ""));
    }
  } catch {
    // Fall back to the generic name when the URL is incomplete while typing.
  }

  return "downloaded-video";
};

export default function App() {
  const [form, setForm] = useState<FormState>({
    videoUrl: initialVideoUrl,
    audioUrl: initialAudioUrl,
    outputName: "downloaded-video",
  });
  const [isProcessing, setIsProcessing] = useState(false);
  const [status, setStatus] = useState<MergeProgress>({
    stage: "idle",
    message: "Paste your audio and video HLS playlist URLs, then download the merged MP4.",
  });
  const [error, setError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const outputPreview = useMemo(
    () => `${buildSuggestedName(form.outputName)}.mp4`.replace(/\.mp4\.mp4$/i, ".mp4"),
    [form.outputName],
  );

  const updateField = (field: keyof FormState, value: string): void => {
    setForm((current) => ({
      ...current,
      [field]: value,
      ...(field !== "outputName" && !current.outputName
        ? { outputName: inferDefaultFileName(field === "videoUrl" ? value : current.videoUrl, field === "audioUrl" ? value : current.audioUrl) }
        : {}),
    }));
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setError(null);

    let videoUrl: string;
    let audioUrl: string;

    try {
      videoUrl = asBrowserUrl(form.videoUrl);
      audioUrl = asBrowserUrl(form.audioUrl);
    } catch (validationError) {
      setStatus({
        stage: "idle",
        message: "Enter valid audio and video URLs before starting.",
      });
      setError(validationError instanceof Error ? validationError.message : "Invalid URL.");
      return;
    }

    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    setIsProcessing(true);

    try {
      await mergeHlsToMp4({
        videoUrl,
        audioUrl,
        outputFileName: form.outputName,
        signal: abortController.signal,
        onProgress: setStatus,
      });

      setStatus({
        stage: "idle",
        message: "Your MP4 download should start automatically.",
      });
    } catch (mergeError) {
      if (mergeError instanceof DOMException && mergeError.name === "AbortError") {
        setStatus({
          stage: "idle",
          message: "Download canceled.",
        });
      } else {
        setStatus({
          stage: "idle",
          message: "The browser could not produce an MP4 from those playlists.",
        });
        setError(
          mergeError instanceof Error
            ? mergeError.message
            : "The merge failed for an unknown reason.",
        );
      }
    } finally {
      abortControllerRef.current = null;
      setIsProcessing(false);
    }
  };

  const handleCancel = (): void => {
    abortControllerRef.current?.abort();
  };

  return (
    <main className="page-shell">
      <section className="card">
        <p className="eyebrow">Browser M3U8 Merger</p>
        <h1>Combine separate audio and video playlists into one MP4.</h1>
        <p className="lead">
          The merge runs in your browser with WebAssembly. Nothing is uploaded to your own server,
          but the source host still must allow browser access to every playlist and segment file.
        </p>

        <form className="form-grid" onSubmit={handleSubmit}>
          <label className="field">
            <span>Video playlist URL</span>
            <input
              type="url"
              placeholder="https://example.com/video.m3u8"
              value={form.videoUrl}
              onChange={(event) => updateField("videoUrl", event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={isProcessing}
              required
            />
          </label>

          <label className="field">
            <span>Audio playlist URL</span>
            <input
              type="url"
              placeholder="https://example.com/audio.m3u8"
              value={form.audioUrl}
              onChange={(event) => updateField("audioUrl", event.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={isProcessing}
              required
            />
          </label>

          <label className="field">
            <span>Output file name</span>
            <input
              type="text"
              placeholder="downloaded-video"
              value={form.outputName}
              onChange={(event) => updateField("outputName", event.target.value)}
              disabled={isProcessing}
            />
            <small>Final file: {outputPreview}</small>
          </label>

          <div className="actions">
            <button className="primary-button" type="submit" disabled={isProcessing}>
              {isProcessing ? "Working..." : "Download MP4"}
            </button>

            {isProcessing ? (
              <button className="secondary-button" type="button" onClick={handleCancel}>
                Cancel
              </button>
            ) : null}
          </div>
        </form>

        <section className="status-panel" aria-live="polite">
          <strong>Status</strong>
          <p>{status.message}</p>
          {status.detail ? <code>{status.detail}</code> : null}
        </section>

        {error ? (
          <section className="error-panel" aria-live="assertive">
            <strong>Could not finish the download</strong>
            <p>{error}</p>
          </section>
        ) : null}

        <section className="tips-panel">
          <strong>Before you try it</strong>
          <ul>
            <li>Some providers block browser access with CORS, even if terminal `ffmpeg` works.</li>
            <li>Very large playlists can consume a lot of memory and CPU in the browser.</li>
            <li>Encrypted or DRM-protected streams are not supported by this simple browser-only app.</li>
          </ul>
        </section>
      </section>
    </main>
  );
}
