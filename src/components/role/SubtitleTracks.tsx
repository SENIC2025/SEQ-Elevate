"use client";

import * as React from "react";
import { CONTENT_LOCALES, isContentLocale } from "@/lib/cms/course-admin-types";
import type { Locale, VideoCaptionTrack, VideoContent } from "@/lib/cms/types";
import { CAPTION_UPLOAD, acceptAttribute, checkFile } from "@/lib/uploads";
import { isStorableMediaUrl, mediaUrlMessage } from "@/lib/media-url";
import { useBlobUpload, type SharedStorage } from "@/components/role/useBlobUpload";
import { UploadStatus } from "@/components/role/UploadFeedback";
import { AlertTriangle, CheckCircle2, Upload } from "lucide-react";

/**
 * D122: a lesson video's subtitles, one WebVTT file per content language.
 * The player starts each learner with theirs (startingTracks) and lists the
 * others in its own menu. Each language is a row with its own upload; the
 * rows share the video's storage status, so what stops an upload is said
 * once, above them.
 */

/** One language's file. `src` is empty for none, a blob: URL while it is only in this browser. */
export interface SubtitleTrack {
  src: string;
  /** The name in the player's menu: the language's own unless the stored file had another. */
  label: string;
  /** A picked file (local, then stored), not a pasted link. */
  uploaded: boolean;
}

export type SubtitleTracks = Record<Locale, SubtitleTrack>;

/** The languages' own names: what the player's menu says. */
const MENU_NAMES: Record<Locale, string> = {
  en: "English",
  de: "Deutsch",
  el: "Ελληνικά",
};

/** The editor's words are English, so its language names are too. */
export const EDITOR_NAMES: Record<Locale, string> = {
  en: "English",
  de: "German",
  el: "Greek",
};

/**
 * A stored video's subtitles by language. A file stored in no content
 * language goes to the language being edited, as the editor always showed
 * it; the first file of a language is the one kept.
 */
export function subtitlesFrom(video: VideoContent | null, lang: Locale): SubtitleTracks {
  const tracks = Object.fromEntries(
    CONTENT_LOCALES.map((code) => [code, { src: "", label: MENU_NAMES[code], uploaded: false }])
  ) as SubtitleTracks;
  for (const track of video?.captions ?? []) {
    const code = isContentLocale(track.lang) ? track.lang : lang;
    if (tracks[code].src) continue;
    tracks[code] = { ...tracks[code], src: track.src, label: track.label.trim() || MENU_NAMES[code] };
  }
  return tracks;
}

/** The subtitles as a save stores them: one default, for a player that doesn't choose by language. */
export function subtitlesToStore(tracks: SubtitleTracks): VideoCaptionTrack[] | undefined {
  const used = CONTENT_LOCALES.filter((code) => tracks[code].src);
  if (!used.length) return undefined;
  return used.map((code, i) => ({
    src: tracks[code].src,
    label: tracks[code].label,
    lang: code,
    ...(i === 0 ? { default: true } : {}),
  }));
}

/** The languages whose file is still only in this browser: learners couldn't load it, so it can't be saved. */
export function localSubtitles(tracks: SubtitleTracks): Locale[] {
  return CONTENT_LOCALES.filter((code) => tracks[code].src.startsWith("blob:"));
}

const inputCls = "rounded-md border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm";

export function SubtitleTrackRow({
  lang,
  track,
  storage,
  describedBy,
  onChange,
}: {
  lang: Locale;
  track: SubtitleTrack;
  storage: SharedStorage;
  /** What stops uploads, when something does. */
  describedBy?: string;
  onChange: (change: (track: SubtitleTrack) => SubtitleTrack) => void;
}) {
  const name = EDITOR_NAMES[lang];
  const upload = useBlobUpload(CAPTION_UPLOAD, storage);
  // Whether the last upload's outcome is still worth showing.
  const [picked, setPicked] = React.useState(false);
  const objectUrl = React.useRef<string | null>(null);
  React.useEffect(
    () => () => {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    },
    []
  );
  const uploading = upload.state.phase === "uploading";
  const pickerDisabled = upload.problem !== null || uploading;
  const local = track.src.startsWith("blob:");

  // The preview uses the local copy while it uploads; only the stored URL
  // can be saved to a lesson.
  function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // so picking the same file again still fires
    if (!file) return;
    setPicked(true);
    if (checkFile(file, CAPTION_UPLOAD).ok) {
      if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
      const url = URL.createObjectURL(file);
      objectUrl.current = url;
      onChange((t) => ({ ...t, src: url, uploaded: true }));
    }
    void send(file);
  }

  async function send(file: File) {
    const from = objectUrl.current;
    const stored = await upload.start(file);
    if (stored) onChange((t) => (t.src === from ? { ...t, src: stored.url } : t));
  }

  function onUrl(value: string) {
    setPicked(false);
    onChange((t) => ({ ...t, src: value.trim(), uploaded: false }));
  }

  const message = !picked
    ? null
    : upload.state.phase === "stored"
      ? { tone: "success" as const, text: "Uploaded — the subtitle file is stored." }
      : upload.state.phase === "failed" || upload.state.phase === "rejected"
        ? { tone: "error" as const, text: upload.state.message }
        : null;
  const failed = picked && upload.state.phase === "failed" ? upload.state : null;
  const remove = (words: string) => (
    <button
      type="button"
      onClick={() => onUrl("")}
      aria-label={`Remove ${name} subtitles`}
      className="font-medium text-[var(--accent)] underline underline-offset-2"
    >
      {words}
    </button>
  );

  return (
    <li className="rounded-md border border-[var(--border)] p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-16 text-sm font-medium">{name}</span>
        <label
          className={`inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] px-3 py-2 text-sm focus-within:ring-2 focus-within:ring-[var(--ring)] ${
            pickerDisabled ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-[var(--surface-muted)]"
          }`}
        >
          <Upload className="h-4 w-4" aria-hidden />
          Upload .vtt
          <span className="sr-only"> ({name} subtitles)</span>
          <input
            type="file"
            accept={acceptAttribute(CAPTION_UPLOAD)}
            onChange={onFile}
            disabled={pickerDisabled}
            aria-describedby={describedBy}
            className="sr-only"
          />
        </label>
        <span className="text-xs text-[var(--muted-foreground)]">or</span>
        <input
          type="url"
          value={track.uploaded ? "" : track.src}
          onChange={(e) => onUrl(e.target.value)}
          placeholder="https://….vtt"
          aria-label={`${name} subtitle file URL`}
          className={`${inputCls} min-w-[180px] flex-1`}
        />
      </div>
      <UploadStatus
        label={`${name} subtitles upload progress`}
        state={upload.state}
        message={message}
        onRetry={failed && !upload.problem ? () => void send(failed.file) : undefined}
      />
      {local ? (
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-[var(--muted-foreground)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-[var(--warning)]" aria-hidden />
          {uploading ? (
            <span>Not saved yet — still uploading.</span>
          ) : (
            <span>
              Not saved yet — the file is only on your computer. Upload it again, paste a link to a .vtt file, or{" "}
              {remove("remove it")}.
            </span>
          )}
        </p>
      ) : isStorableMediaUrl(track.src) ? (
        <p className="mt-1.5 flex items-center gap-1.5 text-xs text-[var(--success)]">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
          {name} subtitles attached.
          {/* An uploaded file's link isn't in the URL box to clear. */}
          {remove("Remove")}
        </p>
      ) : track.src ? (
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-[var(--muted-foreground)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 flex-shrink-0 text-[var(--warning)]" aria-hidden />
          {mediaUrlMessage("caption", "not-web")}
        </p>
      ) : (
        <p className="mt-1.5 text-xs text-[var(--muted-foreground)]">No {name} subtitles yet.</p>
      )}
    </li>
  );
}
